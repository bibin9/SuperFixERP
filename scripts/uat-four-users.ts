// Four test logins on UAT, one per role (UAT, 3 Dec: "4 users only"), run by db:deploy after the other user scripts.
// Only on the UAT host and only once (token in deploy_reset):
//   admin (kept as it is), branch.yas (Branch user), tech.yas1 (Technician) and procurement.test (Procurement, new).
// Every other test login made by the earlier scripts (branch.<code>, tech.<code>N, full name "Test …") is switched
// off, not deleted, so it can be switched on again under Settings, Users. Logins made from HR are not touched.
import { Client } from "pg";
import { dbConfig } from "../lib/env";
import { hashPassword } from "../lib/services/auth";
import { TEST_TECH_PASSWORD, TEST_TECH_PIN } from "./uat-users-cleanup";

const TOKEN = "four-test-users-2026-12-03";
const UAT_DOMAIN = "superfix-uat.up.railway.app";
export const KEEP = ["branch.yas", "tech.yas1", "procurement.test"];

export async function fourUsers(adminUrl: string, log = console.log) {
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query("BEGIN");
    const yas = (await c.query("SELECT id FROM branch WHERE code = 'YAS'")).rows[0]?.id;
    const role = (await c.query("SELECT id FROM role WHERE code = 'procurement'")).rows[0]?.id;
    if (yas && role && !(await c.query("SELECT 1 FROM app_user WHERE username = 'procurement.test'")).rowCount) {
      const u = (await c.query(
        `INSERT INTO app_user (username, full_name, password_hash, pin_hash, pin_set_at, default_branch_id) VALUES ('procurement.test','Test Procurement',$1,$2,now(),$3) RETURNING id`,
        [hashPassword(TEST_TECH_PASSWORD), hashPassword(TEST_TECH_PIN), yas])).rows[0].id;
      await c.query("INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES ($1,$2,$3)", [u, yas, role]);
    }
    const off = (await c.query(
      `UPDATE app_user SET status = 'disabled', updated_at = now()
        WHERE status = 'active' AND full_name LIKE 'Test %' AND (username LIKE 'branch.%' OR username LIKE 'tech.%') AND username <> ALL($1)
        RETURNING username`, [KEEP])).rows.map((r) => r.username);
    log(`four test users: kept ${KEEP.join(", ")}; switched off ${off.length}`);
    await c.query("COMMIT");
    return off;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { await c.end(); }
}

async function main() {
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN ?? "";
  const envName = (process.env.RAILWAY_ENVIRONMENT_NAME ?? "").trim().toLowerCase();
  if (!(domain === UAT_DOMAIN || envName === "uat") && process.env.ALLOW_LOCAL_RESET !== "yes") { console.log("four test users skipped: not the UAT host"); return; }
  const cfg = dbConfig();
  const c = new Client({ connectionString: cfg.adminUrl });
  await c.connect();
  try {
    await c.query("CREATE TABLE IF NOT EXISTS deploy_reset (token text PRIMARY KEY, done_at timestamptz NOT NULL DEFAULT now())");
    if ((await c.query("SELECT 1 FROM deploy_reset WHERE token = $1", [TOKEN])).rowCount) { console.log(`four test users ${TOKEN} already done`); return; }
    await fourUsers(cfg.adminUrl);
    await c.query("INSERT INTO deploy_reset (token) VALUES ($1) ON CONFLICT DO NOTHING", [TOKEN]);
  } finally { await c.end(); }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
