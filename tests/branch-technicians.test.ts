// "Al Qusais has no technicians set up yet" (UAT, 2 Dec 2026) while the branch has one technician. The assign
// list counted only the Technician role, the owner dashboard counted Technician and Foreman, and nothing said
// why a person who looks like a technician was missing. One rule now, and the dialog names who is missing and why.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, branchId } from "./helpers";
import { closePool, withTx } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { techniciansAt, isTechnicianAt, technicianGaps } from "../lib/services/technicians";
import { hashPassword, login } from "../lib/services/auth";
import * as hr from "../lib/services/hr";

let qus: string, yas: string;
const role = async (code: string) => (await adminQuery("SELECT id FROM role WHERE code = $1", [code]))[0].id;
async function user(username: string, name: string, def: string) {
  return (await adminQuery("INSERT INTO app_user (username, full_name, password_hash, default_branch_id) VALUES ($1,$2,$3,$4) RETURNING id", [username, name, hashPassword("Test@12345"), def]))[0].id as string;
}
async function grant(u: string, b: string | null, r: string) {
  await adminQuery("INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES ($1,$2,$3)", [u, b, await role(r)]);
}
const asOmar = async <T>(fn: (c: import("pg").PoolClient) => Promise<T>) => withTx(await ctxFor("omar", "QUS"), fn);

before(async () => {
  await resetTestDb(false);
  qus = await branchId("QUS");
  yas = await branchId("YAS");
});
after(async () => { await closePool(); });

test("a new branch with nobody: empty list and no gaps", async () => {
  assert.deepEqual(await asOmar((c) => techniciansAt(c, qus)), []);
  assert.deepEqual(await asOmar((c) => technicianGaps(c, qus)), []);
});

test("a foreman is not assigned work (supervises, passes QC), and the dialog says so", async () => {
  const f = await user("rafi", "Rafi Foreman", qus);
  await grant(f, qus, "foreman");
  assert.deepEqual(await asOmar((c) => techniciansAt(c, qus)), []);
  assert.equal(await asOmar((c) => isTechnicianAt(c, f, qus)), false);
  const gaps = await asOmar((c) => technicianGaps(c, qus));
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].foreman, true);
  assert.match(gaps[0].reason, /Foreman at this branch/);
});

test("a technician at the branch is on the list and can be assigned there only", async () => {
  const t = await user("tariq", "Tariq Tech", qus);
  await grant(t, qus, "technician");
  assert.deepEqual((await asOmar((c) => techniciansAt(c, qus))).map((x) => x.full_name), ["Tariq Tech"]);
  assert.equal(await asOmar((c) => isTechnicianAt(c, t, qus)), true);
  assert.equal(await asOmar((c) => isTechnicianAt(c, t, yas)), false);
});

test("the dialog explains each person who looks like a technician but cannot be picked", async () => {
  // HR employee at Al Qusais, designation Technician, no login
  const tech = (await adminQuery("SELECT id FROM designation WHERE code = 'TECH'"))[0].id;
  await adminQuery(`INSERT INTO employee (branch_id, emp_no, first_name, last_name, nationality, joining_date, designation_id)
                    VALUES ($1, 'QUS-T1', 'Hari', 'Das', 'IN', '2026-01-01', $2)`, [qus, tech]);
  // login whose home is Al Qusais but whose Technician role was given at Yas
  const w = await user("wrongbranch", "Wrong Branch Tech", qus);
  await grant(w, yas, "technician");
  // login at Al Qusais with the role Advisor, linked to an HR technician
  const a = await user("advtech", "Advisor Tech", qus);
  await grant(a, qus, "advisor");
  await adminQuery(`INSERT INTO employee (branch_id, emp_no, first_name, last_name, nationality, joining_date, designation_id, user_id)
                    VALUES ($1, 'QUS-T2', 'Advisor', 'Tech', 'IN', '2026-01-01', $2, $3)`, [qus, tech, a]);
  // disabled technician
  const d = await user("gone", "Gone Tech", qus);
  await grant(d, qus, "technician");
  await adminQuery("UPDATE app_user SET status = 'disabled' WHERE id = $1", [d]);

  const gaps = await asOmar((c) => technicianGaps(c, qus));
  const by = Object.fromEntries(gaps.map((g) => [g.name, g.reason]));
  assert.match(by["Hari Das"], /no user login/);
  assert.match(by["Wrong Branch Tech"], /technician at Yas.*not at this branch/i);
  assert.match(by["Advisor Tech"], /role Service advisor at this branch/);
  assert.match(by["Gone Tech"], /disabled/);
  assert.equal(by["Tariq Tech"], undefined, "people already on the list are not repeated");
  // none of them can be picked
  assert.deepEqual((await asOmar((c) => techniciansAt(c, qus))).map((t) => t.full_name), ["Tariq Tech"]);
  assert.equal(await asOmar((c) => isTechnicianAt(c, d, qus)), false);
});

test("HR: a technician added in HR gets a login with the Technician role and can be assigned at once", async () => {
  const fatima = await ctxFor("fatima.hr", "HQ");
  const tech = (await adminQuery("SELECT id FROM designation WHERE code = 'TECH'"))[0].id;
  const dept = (await adminQuery("SELECT id FROM department ORDER BY code LIMIT 1"))[0].id;
  const base = { branch_id: qus, first_name: "Suresh", last_name: "Nair", nationality: "IN", date_of_birth: "1990-04-02", gender: "male",
    mobile: "055 210 3399", department_id: dept, designation_id: tech, joining_date: "2026-11-01", pay_method: "iban" };
  const { id: empId, empNo } = await hr.createEmployee(fatima, base);
  const e = (await adminQuery("SELECT user_id FROM employee WHERE id = $1", [empId]))[0];
  assert.ok(e.user_id, "a login was created and linked");
  const u = (await adminQuery("SELECT username, full_name, status FROM app_user WHERE id = $1", [e.user_id]))[0];
  assert.equal(u.username, empNo.toLowerCase());
  assert.equal(u.full_name, "Suresh Nair");
  assert.ok((await asOmar((c) => techniciansAt(c, qus))).some((t) => t.full_name === "Suresh Nair"));
  // nobody knows the random password
  await assert.rejects(login(u.username, "Superfix@2026"));
  // saving again does not create a second login
  const ver = async () => (await adminQuery("SELECT version FROM employee WHERE id = $1", [empId]))[0].version;
  await hr.updateEmployee(fatima, empId, { ...base, user_id: e.user_id, version: await ver() });
  assert.equal((await adminQuery("SELECT count(*)::int n FROM app_user WHERE full_name = 'Suresh Nair'"))[0].n, 1);
  // HR choosing "Not linked" on purpose is respected
  await hr.updateEmployee(fatima, empId, { ...base, user_id: "", version: await ver() });
  assert.equal((await adminQuery("SELECT user_id FROM employee WHERE id = $1", [empId]))[0].user_id, null);
  assert.equal((await adminQuery("SELECT count(*)::int n FROM app_user WHERE full_name = 'Suresh Nair'"))[0].n, 1);
  await hr.updateEmployee(fatima, empId, { ...base, user_id: e.user_id, version: await ver() });

  // a transfer moves the Technician role with the employee
  await hr.transferEmployee(fatima, { employee_id: empId, to_branch_id: yas, effective_date: "2026-11-15", reason: "cover" });
  assert.ok(!(await asOmar((c) => techniciansAt(c, qus))).some((t) => t.full_name === "Suresh Nair"));
  const atYas = await adminQuery(`SELECT 1 FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id WHERE ubr.user_id = $1 AND ubr.branch_id = $2 AND r.code = 'technician'`, [e.user_id, yas]);
  assert.equal(atYas.length, 1);
});

test("HR: staff whose designation has no login role (accountant, driver) get no automatic login", async () => {
  // 2 Dec: the login role comes from the designation. A foreman works on cars (Technician); an advisor is a
  // Branch user (a role this full demo set does not have, see four-roles / users-cleanup tests).
  const fatima = await ctxFor("fatima.hr", "HQ");
  const dept = (await adminQuery("SELECT id FROM department ORDER BY code LIMIT 1"))[0].id;
  for (const code of ["ACCT", "DRIVER"]) {
    const d = (await adminQuery("SELECT id FROM designation WHERE code = $1", [code]))[0].id;
    const { id: empId } = await hr.createEmployee(fatima, { branch_id: qus, first_name: "Staff", last_name: code, nationality: "IN", date_of_birth: "1990-04-02",
      gender: "male", mobile: "055 210 3398", department_id: dept, designation_id: d, joining_date: "2026-11-01", pay_method: "iban" });
    assert.equal((await adminQuery("SELECT user_id FROM employee WHERE id = $1", [empId]))[0].user_id, null, code);
  }
});
