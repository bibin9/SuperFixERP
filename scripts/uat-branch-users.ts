// Test Branch user logins on UAT (2 Dec 2026), run by db:deploy after the users clean-up. Only on the UAT host and
// only once (token in deploy_reset): every active workshop branch gets one "branch.<code>" login with the role
// Branch user there, with the same known password and PIN as the test technicians. Test logins, not HR employees.
import { Client } from "pg";
import { dbConfig } from "../lib/env";
import { hashPassword } from "../lib/services/auth";
import { TEST_TECH_PASSWORD, TEST_TECH_PIN } from "./uat-users-cleanup";

const TOKEN = "branch-users-2026-12-02";
const UAT_DOMAIN = "superfix-uat.up.railway.app";

export async function makeBranchUsers(adminUrl: string, log = console.log) {
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query("BEGIN");
    const role = (await c.query("SELECT id FROM role WHERE code = 'branch_user'")).rows[0]?.id;
    if (!role) { log("branch users: no Branch user role"); await c.query("ROLLBACK"); return []; }
    const made: string[] = [];
    for (const b of (await c.query("SELECT id, code FROM branch WHERE active AND branch_type = 'workshop' ORDER BY code")).rows) {
      const login = `branch.${String(b.code).toLowerCase()}`;
      if ((await c.query("SELECT 1 FROM app_user WHERE username = $1", [login])).rowCount) continue;
      const u = (await c.query(
        `INSERT INTO app_user (username, full_name, password_hash, pin_hash, pin_set_at, default_branch_id) VALUES ($1,$2,$3,$4,now(),$5) RETURNING id`,
        [login, `Test Branch User (${b.code})`, hashPassword(TEST_TECH_PASSWORD), hashPassword(TEST_TECH_PIN), b.id])).rows[0].id;
      await c.query("INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES ($1,$2,$3)", [u, b.id, role]);
      made.push(login);
    }
    log(`test branch users: ${made.length ? made.join(", ") : "none needed"}`);
    await c.query("COMMIT");
    return made;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { await c.end(); }
}

async function main() {
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN ?? "";
  const envName = (process.env.RAILWAY_ENVIRONMENT_NAME ?? "").trim().toLowerCase();
  if (!(domain === UAT_DOMAIN || envName === "uat") && process.env.ALLOW_LOCAL_RESET !== "yes") { console.log("branch users skipped: not the UAT host"); return; }
  const cfg = dbConfig();
  const c = new Client({ connectionString: cfg.adminUrl });
  await c.connect();
  try {
    await c.query("CREATE TABLE IF NOT EXISTS deploy_reset (token text PRIMARY KEY, done_at timestamptz NOT NULL DEFAULT now())");
    if ((await c.query("SELECT 1 FROM deploy_reset WHERE token = $1", [TOKEN])).rowCount) { console.log(`branch users ${TOKEN} already done`); return; }
    await makeBranchUsers(cfg.adminUrl);
    await c.query("INSERT INTO deploy_reset (token) VALUES ($1) ON CONFLICT DO NOTHING", [TOKEN]);
  } finally { await c.end(); }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
