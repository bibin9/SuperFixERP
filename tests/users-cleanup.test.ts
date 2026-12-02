// UAT, 2 Dec 2026: "remove all the existing users and roles except admin", "HR to user should come
// automatically", "create multiple technicians". Proves the one-time UAT clean-up, the automatic login for
// every HR employee (role from the designation), and the simplified Users screen services.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { dbConfig } from "../lib/env";
import { ctxFor } from "../lib/ctx-helper";
import { cleanupUsers, TEST_TECH_PIN } from "../scripts/uat-users-cleanup";
import * as hr from "../lib/services/hr";
import * as adm from "../lib/services/admin";
import { login } from "../lib/services/auth";

let QUS: string, YAS: string;
let result: Record<string, unknown>;
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];

before(async () => {
  await resetTestDb(true);
  await adminQuery("SELECT consolidate_to_four_roles()");
  QUS = await branchId("QUS");
  YAS = await branchId("YAS");
  result = await cleanupUsers(dbConfig().adminUrl, () => {});
});
after(async () => { await closePool(); });

test("only the admin, the HR logins and the test technicians are left; the rest deleted or switched off and hidden", async () => {
  const live = (await adminQuery("SELECT username FROM app_user WHERE status = 'active' AND archived_at IS NULL ORDER BY 1")).map((r) => r.username);
  assert.ok(live.includes("admin"));
  for (const demo of ["saeed", "priya", "yousef", "khalid", "anil", "maryam", "omar", "sara", "ramesh"]) assert.ok(!live.includes(demo), demo);
  // Demo users who did work (invoices, approvals, audit) are kept switched off and hidden, never deleted.
  const priya = await one("SELECT status, archived_at FROM app_user WHERE username = 'priya'");
  assert.equal(priya.status, "disabled");
  assert.ok(priya.archived_at);
  assert.equal((await adminQuery("SELECT 1 FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id WHERE u.archived_at IS NOT NULL")).length, 0, "no access left");
  assert.equal(Number(result.users_deleted) + Number(result.users_switched_off) > 0, true);
  // The admin is the Admin for every branch.
  assert.deepEqual(await adminQuery("SELECT ubr.branch_id, r.code FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id JOIN app_user u ON u.id = ubr.user_id WHERE u.username = 'admin'"), [{ branch_id: null, code: "admin" }]);
});

test("only the four roles are left, with their screens", async () => {
  assert.deepEqual((await adminQuery("SELECT code FROM role WHERE archived_at IS NULL ORDER BY code")).map((r) => r.code), ["admin", "branch_user", "procurement", "technician"]);
  assert.equal((await adminQuery("SELECT 1 FROM role WHERE archived_at IS NULL AND NOT active")).length, 0);
  assert.ok((await one("SELECT count(*)::int n FROM permission p JOIN role r ON r.id = p.role_id WHERE r.code = 'branch_user'")).n > 10);
  const { roles } = await adm.listRoles(await ctxFor("admin"));
  assert.deepEqual(roles.map((r) => r.code).sort(), ["admin", "branch_user", "procurement", "technician"]);
});

test("every branch has at least three technicians to test with, each with a working PIN", async () => {
  for (const b of await adminQuery("SELECT id, code FROM branch WHERE active AND branch_type = 'workshop'")) {
    const n = (await one(`SELECT count(DISTINCT u.id)::int n FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id JOIN app_user u ON u.id = ubr.user_id
                           WHERE r.code = 'technician' AND ubr.branch_id = $1 AND u.status = 'active'`, [b.id])).n;
    assert.ok(n >= 3, `${b.code}: ${n}`);
  }
  assert.ok((result.testTechnicians as string[]).includes("tech.qus1"), "Al Qusais got test technicians");
  assert.ok(!(result.testTechnicians as string[]).some((x) => x.startsWith("tech.hq")), "not the head office");
  assert.ok(await login("tech.qus1", "Superfix@2026", { ip: "127.0.0.1" }), "the test password works");
  const bcrypt = (await import("bcryptjs")).default;
  assert.ok(bcrypt.compareSync(TEST_TECH_PIN, (await one("SELECT pin_hash FROM app_user WHERE username = 'tech.qus1'")).pin_hash), "the test PIN is set");
});

test("an employee added in HR gets a login with the role from the designation, and the Admin only sets a password or PIN", async () => {
  const admin = await ctxFor("admin", "QUS");
  const dept = (await one("SELECT id FROM department ORDER BY code LIMIT 1")).id;
  const des = async (code: string) => (await one("SELECT id, login_role FROM designation WHERE code = $1", [code]));
  assert.equal((await des("ADVISOR")).login_role, "branch_user");
  assert.equal((await des("FOREMAN")).login_role, "technician");
  assert.equal((await des("STORE")).login_role, "procurement");
  assert.equal((await des("ACCT")).login_role, "none");
  const add = async (code: string, first: string) => (await hr.createEmployee(admin, { branch_id: QUS, first_name: first, last_name: "Test", nationality: "IN", date_of_birth: "1990-04-02",
    gender: "male", mobile: "055 210 3397", email: `${first.toLowerCase()}@example.com`, department_id: dept, designation_id: (await des(code)).id, joining_date: "2026-12-01", pay_method: "iban" })).id;
  const roleOf = async (empId: string) => adminQuery(`SELECT r.code, ubr.branch_id, u.full_name, u.mobile, u.default_branch_id FROM employee e JOIN app_user u ON u.id = e.user_id
      JOIN user_branch_role ubr ON ubr.user_id = u.id JOIN role r ON r.id = ubr.role_id WHERE e.id = $1`, [empId]);
  const adv = await roleOf(await add("ADVISOR", "Asha"));
  assert.equal(adv.length, 1);
  assert.equal(adv[0].code, "branch_user");
  assert.equal(adv[0].branch_id, QUS);
  assert.equal(adv[0].full_name, "Asha Test");
  assert.equal(adv[0].default_branch_id, QUS);
  assert.ok(adv[0].mobile, "mobile copied from HR");
  assert.deepEqual((await roleOf(await add("STORE", "Ravi"))).map((r) => [r.code, r.branch_id]), [["procurement", null]]);
  assert.deepEqual((await roleOf(await add("FOREMAN", "Babu"))).map((r) => r.code), ["technician"]);
  const acct = await add("ACCT", "Nisha");
  assert.equal((await one("SELECT user_id FROM employee WHERE id = $1", [acct])).user_id, null, "no login role, no login");
  // The Admin sets a PIN for the HR technician; weak PINs are refused.
  const babu = (await one("SELECT u.id FROM app_user u WHERE full_name = 'Babu Test'")).id;
  await assert.rejects(adm.setUserPin(admin, babu, "1234"), /too easy/);
  await adm.setUserPin(admin, babu, "4826");
  assert.ok((await one("SELECT pin_hash FROM app_user WHERE id = $1", [babu])).pin_hash);
});

test("Users screen: one step to create a user with a role and branches; Admin and Procurement cover every branch", async () => {
  const admin = await ctxFor("admin", "QUS");
  const role = async (code: string) => (await one("SELECT id FROM role WHERE code = $1", [code])).id;
  await assert.rejects(adm.createUser(admin, { full_name: "No Branch", username: "nobranch", password: "Passw0rd!x", role_id: await role("branch_user") }), /Tick at least one branch/);
  const { id } = await adm.createUser(admin, { full_name: "Two Branches", username: "twob", password: "Passw0rd!x", role_id: await role("branch_user"), branch_ids: [QUS, YAS] });
  assert.equal((await adminQuery("SELECT 1 FROM user_branch_role WHERE user_id = $1", [id])).length, 2);
  await adm.setUserAccess(admin, id, await role("procurement"), [QUS]);
  assert.deepEqual(await adminQuery("SELECT branch_id FROM user_branch_role WHERE user_id = $1", [id]), [{ branch_id: null }]);
  // The last Admin cannot be turned into something else.
  await assert.rejects(adm.setUserAccess(admin, admin.userId, await role("branch_user"), [QUS]), /last Admin/);
  // Hidden (archived) users never show; switched-off ones only when asked.
  const names = (await adm.listUsers(admin)).map((u) => u.username);
  assert.ok(names.includes("twob") && !names.includes("priya"));
  assert.ok(!(await adm.listUsers(admin, true)).map((u) => u.username).includes("priya"));
});
