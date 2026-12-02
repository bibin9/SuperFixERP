// One-time clean-up of users and roles on UAT (2 Dec 2026), run by db:deploy after the migrations.
// Runs only on the UAT host (the same check as reset-if-requested.ts), never anywhere else, and only once:
// the token is recorded in deploy_reset. It
//   1. keeps the "admin" login, removes the demo logins (even those linked to demo HR records), deletes or switches off every other login (switched off and hidden when it has
//      history), removes every role except the four, and rebuilds the logins of HR employees from HR;
//   2. makes sure every workshop branch has at least three technicians to test with (test logins, not HR employees, so
//      payroll and WPS stay clean), each with the same known password and PIN.
import { Client } from "pg";
import { dbConfig } from "../lib/env";
import { hashPassword } from "../lib/services/auth";
import { USERS } from "./seed";

const TOKEN = "users-cleanup-2026-12-02";
const UAT_DOMAIN = "superfix-uat.up.railway.app";
export const TEST_TECH_PASSWORD = "Superfix@2026";
/** One PIN for every test technician, so it is easy to hand out (the bay tablet asks who you are first). */
export const TEST_TECH_PIN = "4826";

export async function cleanupUsers(adminUrl: string, log = console.log) {
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query("BEGIN");
    const r = (await c.query("SELECT cleanup_users_to_four_roles('admin', $1) r", [USERS.map((u) => u[0])])).rows[0].r;
    log(`users clean-up: ${JSON.stringify(r)}`);
    const tech = (await c.query("SELECT id FROM role WHERE code = 'technician'")).rows[0].id;
    const branches = (await c.query("SELECT id, code FROM branch WHERE active AND branch_type = 'workshop' ORDER BY code")).rows;
    const made: string[] = [];
    for (const b of branches) {
      const have = (await c.query(
        `SELECT count(DISTINCT u.id)::int n FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id
          WHERE ubr.branch_id = $1 AND ubr.role_id = $2 AND u.status = 'active'`, [b.id, tech])).rows[0].n;
      for (let n = 1; n <= 3 - have; n++) {
        let login = `tech.${String(b.code).toLowerCase()}${n}`;
        for (let k = 2; (await c.query("SELECT 1 FROM app_user WHERE username = $1", [login])).rowCount; k++) login = `tech.${String(b.code).toLowerCase()}${n}-${k}`;
        const pin = TEST_TECH_PIN;
        const u = (await c.query(
          `INSERT INTO app_user (username, full_name, password_hash, pin_hash, pin_set_at, default_branch_id) VALUES ($1,$2,$3,$4,now(),$5) RETURNING id`,
          [login, `Test Technician ${n} (${b.code})`, hashPassword(TEST_TECH_PASSWORD), hashPassword(pin), b.id])).rows[0].id;
        await c.query("INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES ($1,$2,$3)", [u, b.id, tech]);
        made.push(login);
      }
    }
    log(`test technicians: ${made.length ? made.join(", ") : "none needed"}`);
    await c.query("COMMIT");
    return { ...r, testTechnicians: made };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { await c.end(); }
}

async function main() {
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN ?? "";
  const envName = (process.env.RAILWAY_ENVIRONMENT_NAME ?? "").trim().toLowerCase();
  if (!(domain === UAT_DOMAIN || envName === "uat") && process.env.ALLOW_LOCAL_RESET !== "yes") { console.log("users clean-up skipped: not the UAT host"); return; }
  const cfg = dbConfig();
  const c = new Client({ connectionString: cfg.adminUrl });
  await c.connect();
  try {
    await c.query("CREATE TABLE IF NOT EXISTS deploy_reset (token text PRIMARY KEY, done_at timestamptz NOT NULL DEFAULT now())");
    if ((await c.query("SELECT 1 FROM deploy_reset WHERE token = $1", [TOKEN])).rowCount) { console.log(`users clean-up ${TOKEN} already done`); return; }
  } finally { await c.end(); }
  await cleanupUsers(cfg.adminUrl);
  const d = new Client({ connectionString: cfg.adminUrl });
  await d.connect();
  try { await d.query("INSERT INTO deploy_reset (token) VALUES ($1) ON CONFLICT DO NOTHING", [TOKEN]); } finally { await d.end(); }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
