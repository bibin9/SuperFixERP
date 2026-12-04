// 4 Dec: users who work in every branch pick "All branches" or one branch in the dropdown. Lists follow the choice;
// opening a record, search and creating are unchanged; users of some branches only are unchanged.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, branchId } from "./helpers";
import { closePool, withAnonTx } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { listScope, loadCtx } from "../lib/access";
import { listEnquiries, enquiryCounts } from "../lib/services/enquiries";
import { listInvoices } from "../lib/services/billing";
import { switchBranch } from "../lib/services/auth";
import { AppError } from "../lib/errors";

let YAS: string, QUS: string;
before(async () => { await resetTestDb(true); await adminQuery("SELECT consolidate_to_four_roles()"); YAS = await branchId("YAS"); QUS = await branchId("QUS"); });
after(async () => { await closePool(); });

const codes = (rows: { doc_no: string }[]) => new Set(rows.map((r) => r.doc_no.split("-")[0]));

test("Admin: All branches lists every branch; one branch lists only that branch", async () => {
  const all = await ctxFor("admin", "YAS");
  assert.equal(all.viewAll, true, "All branches until a branch is picked");
  assert.equal(listScope(all), all);
  const everyBranch = codes(await listEnquiries(listScope(all), "", "", 0));
  assert.ok(everyBranch.has("YAS") && everyBranch.has("QUS"), "both branches listed: " + [...everyBranch]);

  const yasOnly = { ...all, viewAll: false };
  const enq = await listEnquiries(listScope(yasOnly), "", "", 0);
  assert.ok(enq.length > 0);
  assert.deepEqual([...codes(enq)], ["YAS"]);
  const inv = await listInvoices(listScope(yasOnly), { status: "", q: "" }, 0);
  assert.ok(inv.every((r: { branch_id?: string; doc_no: string }) => (r.branch_id ? r.branch_id === YAS : r.doc_no.startsWith("YAS"))), "invoices: Yas only");
  const cAll = await enquiryCounts(listScope(all)), cYas = await enquiryCounts(listScope(yasOnly));
  assert.ok(JSON.stringify(cAll) !== JSON.stringify(cYas), "counts follow the choice");
  // Picking a branch narrows lists only: the full context (open, search, create) still reaches every branch.
  assert.equal(yasOnly.allBranches, true);
  assert.ok(yasOnly.branchIds.includes(QUS));
});

test("a branch user is unchanged and cannot pick All branches", async () => {
  const bu = await ctxFor("priya", "YAS");
  assert.equal(bu.viewAll, false);
  assert.equal(listScope(bu), bu);
  await assert.rejects(switchBranch(bu, "all"), (e: unknown) => e instanceof AppError);
});

test("the session remembers the choice", async () => {
  const uid = (await adminQuery("SELECT id FROM app_user WHERE username = 'admin'"))[0].id;
  const sid = (await adminQuery("INSERT INTO session (token_hash, user_id, current_branch_id) VALUES ('t-allbr', $1, $2) RETURNING id", [uid, YAS]))[0].id;
  const base = await withAnonTx((c) => loadCtx(c, uid, YAS, { sessionId: sid }));
  await switchBranch(base!, QUS);
  let s = (await adminQuery("SELECT current_branch_id, view_all_branches FROM session WHERE id = $1", [sid]))[0];
  assert.equal(s.current_branch_id, QUS); assert.equal(s.view_all_branches, false);
  await switchBranch(base!, "all");
  s = (await adminQuery("SELECT current_branch_id, view_all_branches FROM session WHERE id = $1", [sid]))[0];
  assert.equal(s.current_branch_id, QUS, "new documents still go to the branch picked last"); assert.equal(s.view_all_branches, true);
});
