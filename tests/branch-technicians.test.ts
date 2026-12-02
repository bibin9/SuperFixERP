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
import { hashPassword } from "../lib/services/auth";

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
