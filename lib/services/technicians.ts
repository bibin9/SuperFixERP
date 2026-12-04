import type { PoolClient } from "pg";

/**
 * Who can be assigned work at a branch: an active user with the Technician role at that branch
 * (WS-02). A foreman supervises and records the quality check, so is not on the list.
 */
const TECH_ROLE_SQL = `r.code = 'technician'`;
/** Roles and designations that make someone look like a technician, for explaining who is missing. */
const LOOKS_TECH_ROLE_SQL = `r.code IN ('technician','foreman')`;

export async function techniciansAt(c: PoolClient, branchId: string): Promise<{ id: string; full_name: string; skills: string | null }[]> {
  return (await c.query(
    `SELECT DISTINCT u.id, u.full_name,
       (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM technician_skill ts JOIN skill s ON s.id = ts.skill_id WHERE ts.user_id = u.id AND ts.active AND s.active) skills
     FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id JOIN role r ON r.id = ubr.role_id
      WHERE ${TECH_ROLE_SQL} AND ubr.branch_id = $1 AND u.status = 'active' ORDER BY u.full_name`, [branchId])).rows;
}

export async function isTechnicianAt(c: PoolClient, userId: string, branchId: string) {
  return !!(await c.query(
    `SELECT 1 FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id JOIN app_user u ON u.id = ubr.user_id
      WHERE ubr.user_id = $1 AND ubr.branch_id = $2 AND ${TECH_ROLE_SQL} AND u.status = 'active'`, [userId, branchId])).rowCount;
}

export type TechnicianGap = { name: string; reason: string; userId: string | null; employeeId: string | null;
  /** A foreman is left off on purpose: worth explaining only when the branch has nobody else to pick. */
  foreman: boolean };

/**
 * People who look like technicians of the branch but cannot be assigned, each with the reason, so the
 * "nobody to choose" message can say exactly what to fix instead of a generic hint:
 *  - an HR employee of the branch with a technician or foreman designation who has no user login,
 *  - a login that is disabled,
 *  - a login whose role at this branch is something else (a Foreman, say), or whose Technician role is at another branch.
 */
export async function technicianGaps(c: PoolClient, branchId: string): Promise<TechnicianGap[]> {
  const rows = (await c.query(
    `WITH ok AS (
       SELECT DISTINCT ubr.user_id FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id JOIN app_user u ON u.id = ubr.user_id
        WHERE ${TECH_ROLE_SQL} AND ubr.branch_id = $1 AND u.status = 'active'),
     people AS (
       -- HR employees of the branch whose designation reads technician or foreman
       SELECT e.id employee_id, e.user_id, e.first_name || ' ' || e.last_name name, (d.code = 'FOREMAN' OR d.name_en ~* 'foreman') is_foreman
         FROM employee e JOIN designation d ON d.id = e.designation_id
        WHERE e.branch_id = $1 AND e.status = 'active' AND (d.code IN ('TECH','SR-TECH','FOREMAN') OR d.name_en ~* '(technician|mechanic|foreman)')
       UNION
       -- logins whose home branch is this one, holding a technician role somewhere
       SELECT NULL, u.id, u.full_name, false FROM app_user u
        WHERE u.default_branch_id = $1
          AND EXISTS (SELECT 1 FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id WHERE ubr.user_id = u.id AND ${LOOKS_TECH_ROLE_SQL}))
     SELECT p.employee_id, p.user_id, p.is_foreman, coalesce(u.full_name, p.name) name, u.status,
            (SELECT r.name FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id WHERE ubr.user_id = p.user_id AND ubr.branch_id = $1) role_here,
            (SELECT r.code FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id WHERE ubr.user_id = p.user_id AND ubr.branch_id = $1) role_here_code,
            (SELECT string_agg(coalesce(b.name_en, 'all branches'), ', ') FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id LEFT JOIN branch b ON b.id = ubr.branch_id
              WHERE ubr.user_id = p.user_id AND ${TECH_ROLE_SQL} AND ubr.branch_id IS DISTINCT FROM $1) tech_elsewhere
       FROM people p LEFT JOIN app_user u ON u.id = p.user_id
      WHERE p.user_id IS NULL OR p.user_id NOT IN (SELECT user_id FROM ok)
      ORDER BY 4`, [branchId])).rows;
  const seen = new Set<string>();
  const out: TechnicianGap[] = [];
  for (const r of rows) {
    const key = r.user_id ?? `e:${r.employee_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let reason: string;
    const foreman = r.role_here_code === "foreman" || (!r.user_id && r.is_foreman);
    if (!r.user_id) reason = "is in HR but has no user login. Create a user with the role Technician at this branch, then link it on the employee record.";
    else if (r.status !== "active") reason = "has a user login that is disabled. Enable it under Admin, Users.";
    else if (r.role_here_code === "foreman") reason = "is a Foreman at this branch. Foremen supervise and pass the quality check, so they are not assigned work. If this person works on cars, change the role to Technician under Admin, Users.";
    else if (r.role_here) reason = `has the role ${r.role_here} at this branch. Change it to Technician under Admin, Users.`;
    else if (r.tech_elsewhere) reason = `is a technician at ${r.tech_elsewhere}, not at this branch. Add the role Technician at this branch under Admin, Users.`;
    else reason = "has no role at this branch. Add the role Technician at this branch under Admin, Users.";
    out.push({ name: r.name, reason, userId: r.user_id, employeeId: r.employee_id, foreman });
  }
  return out;
}
