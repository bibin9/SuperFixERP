// UAT, 2 Dec 2026: the client works with four roles only (Admin, Branch user, Technician, Procurement head
// office). Migration 046 folds the ten demo roles into these four; this proves the whole enquiry-to-invoice
// flow, the approvals and the stock transfers work with nothing else.
import "./env";
import crypto from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, changeStatus } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { createJobCard } from "./helpers";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { issueToJobLine } from "../lib/services/stock";
import * as ws from "../lib/services/workshop";
import * as bl from "../lib/services/billing";
import * as bm from "../lib/services/billing-more";
import * as so from "../lib/services/stock-ops";
import { inbox, act } from "../lib/services/workflow";
import { setUserBranchRole } from "../lib/services/admin";
import { techniciansAt } from "../lib/services/technicians";
import { withAnonTx } from "../lib/db";
import "../lib/services/workflow-handlers";

const key = () => crypto.randomUUID();
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let items: Record<string, string>, svc: Record<string, string>, YAS: string, QUS: string, cust: string, veh: string;

before(async () => {
  await resetTestDb(true);
  await adminQuery("SELECT consolidate_to_four_roles()");
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  YAS = await branchId("YAS");
  QUS = await branchId("QUS");
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
});
after(async () => { await closePool(); });

const roleOf = async (username: string) =>
  (await adminQuery("SELECT r.code FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id JOIN app_user u ON u.id = ubr.user_id WHERE u.username = $1 ORDER BY r.code", [username])).map((r) => r.code);

test("every login is on one of the four roles; the old roles are switched off", async () => {
  const used = (await adminQuery("SELECT DISTINCT r.code FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id ORDER BY 1")).map((r) => r.code);
  assert.deepEqual(used, ["admin", "branch_user", "procurement", "technician"]);
  assert.deepEqual((await adminQuery("SELECT code FROM role WHERE active ORDER BY code")).map((r) => r.code), ["admin", "branch_user", "procurement", "technician"]);
  assert.deepEqual(await roleOf("saeed"), ["admin"]);      // owner
  assert.deepEqual(await roleOf("maryam"), ["admin"]);     // accountant
  assert.deepEqual(await roleOf("yousef"), ["branch_user"]); // branch manager
  assert.deepEqual(await roleOf("priya"), ["branch_user", "branch_user"]); // advisor at two branches
  assert.deepEqual(await roleOf("khalid"), ["technician"]); // foreman
  assert.deepEqual(await roleOf("anil"), ["procurement"]);  // stock keeper
  assert.equal((await one("SELECT branch_id FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id WHERE u.username = 'anil'")).branch_id, null, "procurement covers every branch");
  // No approval step is left pointing at a role nobody can hold.
  assert.equal((await adminQuery("SELECT 1 FROM workflow_step s JOIN role r ON r.id = s.approver_role_id WHERE s.enabled AND NOT r.active")).length, 0);
  // Running it again changes nothing.
  await adminQuery("SELECT consolidate_to_four_roles()");
  assert.deepEqual(await roleOf("khalid"), ["technician"]);
  // An old role cannot be handed out again.
  const admin = await ctxFor("admin");
  const foreman = await id("role", "code = $1", ["foreman"]);
  await assert.rejects(setUserBranchRole(admin, await id("app_user", "username = $1", ["ramesh"]), YAS, foreman), /switched off/);
});

test("the former foreman can now be assigned work", async () => {
  const names = await withAnonTx(async (c) => (await techniciansAt(c, YAS)).map((t) => t.full_name));
  assert.ok(names.includes("Khalid Rahman"));
});

test("enquiry to invoice with only a branch user and a technician", async () => {
  const bu = await ctxFor("priya", "YAS");
  const tech = await ctxFor("khalid", "YAS");
  const e = await createEnquiry(bu, { follow_up_at: "2026-12-02T10:00", customer_id: cust, vehicle_id: veh, service_asked: "brakes", source: "walk_in" });
  await addEnquiryLine(bu, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  await addEnquiryLine(bu, e.id, { line_type: "part", item_id: items["WPR-24"], qty: "2" });
  const qt = await saveQuotation(bu, e.id, {});
  assert.equal(qt.status, "ready_to_send");
  await sendQuotation(bu, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(bu, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  const job = await createJobCard(bu, e.id, { odometer_in: "410000" });
  const lines = await adminQuery("SELECT id, line_type, qty FROM job_line WHERE job_card_id = $1 ORDER BY line_no", [job.id]);
  const labour = lines.find((l) => l.line_type === "labour")!.id;
  // Parts first (UAT, 2 Dec): the branch user issues the parts from the branch store, then assigns the technician.
  await assert.rejects(ws.setAssignments(bu, labour, [tech.userId]), (x: unknown) => x instanceof AppError && /Issue the parts first/.test(x.message));
  for (const l of lines.filter((x) => x.line_type === "part")) await issueToJobLine(bu, l.id, l.qty);
  await ws.setAssignments(bu, labour, [tech.userId]);
  await ws.clock(tech, labour, "clock_in");
  await ws.clock(tech, labour, "clock_out");
  await changeStatus(bu, job.id, "quality_check");
  const done = Object.fromEntries((await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist' AND active")).map((r) => [r.code, "done"]));
  // The technician cannot pass the work; the branch user records the quality check.
  await assert.rejects(ws.recordQc(tech, job.id, done, {}), (x: unknown) => x instanceof AppError && x.code === "forbidden");
  assert.equal(await ws.recordQc(bu, job.id, done, {}), true);
  const inv = await bl.postInvoice(bu, job.id, key());
  const total = (await one("SELECT grand_total FROM sales_invoice WHERE id = $1", [inv.id])).grand_total;
  await bl.recordReceipt(bu, { invoice_id: inv.id, method: "card", amount: total, reference: "SLIP-4R", idempotency_key: key() });
  const chk = Object.fromEntries((await adminQuery("SELECT code FROM lookup_value WHERE list = 'delivery_checklist'")).map((r) => [`chk_${r.code}`, "on"]));
  await ws.deliver(bu, job.id, { ...chk, old_parts: "none", received_by_name: "Fatima", odometer_out: "410010" });
  // Paid and handed over: the job closes by itself.
  assert.equal((await one("SELECT status FROM job_card WHERE id = $1", [job.id])).status, "closed");

  // A credit note from the branch goes to the Admin.
  const line = await one("SELECT id FROM sales_invoice_line WHERE invoice_id = $1 AND item_id IS NOT NULL", [inv.id]);
  const cn = await bm.createCreditNote(bu, inv.id, { reason: "goods_returned", lines: [{ invoice_line_id: line.id, qty: "1", stock_action: "restock" }] });
  assert.equal(cn.status, "pending_approval");
  const admin = await ctxFor("admin", "YAS");
  const task = (await inbox(admin)).find((t) => t.doc_id === cn.id);
  assert.ok(task, "the Admin sees the credit note");
  await act(admin, task!.task_id, "approved");
  assert.equal((await one("SELECT status FROM credit_note WHERE id = $1", [cn.id])).status, "posted");
});

test("a discount above the branch limit (10%) waits for the Admin; within it goes straight through", async () => {
  const bu = await ctxFor("priya", "YAS");
  const quote = async (pct: number) => {
    const e = await createEnquiry(bu, { follow_up_at: "2026-12-02T10:00", customer_id: cust, vehicle_id: veh, service_asked: "diag", source: "walk_in" });
    await addEnquiryLine(bu, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
    const t = Number((await one("SELECT sum(qty * unit_price) t FROM job_line WHERE enquiry_id = $1", [e.id])).t);
    return saveQuotation(bu, e.id, { doc_discount: (t * pct).toFixed(2) });
  };
  assert.equal((await quote(0.05)).status, "ready_to_send");
  const q = await quote(0.3);
  assert.equal(q.status, "pending_internal_approval");
  const admin = await ctxFor("admin", "YAS");
  const task = (await inbox(admin)).find((t) => t.doc_id === q.id);
  assert.ok(task);
  await act(admin, task!.task_id, "approved");
  assert.equal((await one("SELECT status FROM quotation WHERE id = $1", [q.id])).status, "ready_to_send");
});

test("transfers: Procurement approves a branch's request; Procurement's own request goes to the Admin", async () => {
  const bu = await ctxFor("priya", "YAS");
  const proc = await ctxFor("anil", "YAS");
  const t1 = await so.requestTransfer(bu, { from_branch_id: QUS, lines: [{ item_id: items["FLT-AIR-17801"], qty: "1" }] });
  assert.equal(t1.status, "requested");
  const task1 = (await inbox(proc)).find((t) => t.doc_id === t1.id);
  assert.ok(task1, "procurement approves transfers");
  await act(proc, task1!.task_id, "approved");
  const t2 = await so.requestTransfer(proc, { from_branch_id: QUS, lines: [{ item_id: items["FLT-AIR-17801"], qty: "1" }] });
  assert.equal((await inbox(proc)).find((t) => t.doc_id === t2.id), undefined, "never their own");
  assert.ok((await inbox(await ctxFor("admin", "YAS"))).find((t) => t.doc_id === t2.id), "nobody else in procurement, so the Admin gets it");
});

test("the only Admin's own credit note is not stuck: it passes and the log says why", async () => {
  // One Admin, as at the client.
  await adminQuery("DELETE FROM user_branch_role WHERE user_id IN (SELECT id FROM app_user WHERE username IN ('saeed','maryam','fatima.hr'))");
  const admin = await ctxFor("admin", "YAS");
  const inv = await one("SELECT i.id FROM sales_invoice i WHERE i.branch_id = $1 AND EXISTS (SELECT 1 FROM sales_invoice_line l WHERE l.invoice_id = i.id AND l.item_id IS NOT NULL) ORDER BY i.doc_no DESC LIMIT 1", [YAS]);
  const line = await one("SELECT id FROM sales_invoice_line WHERE invoice_id = $1 AND item_id IS NOT NULL", [inv.id]);
  const cn = await bm.createCreditNote(admin, inv.id, { reason: "goods_returned", lines: [{ invoice_line_id: line.id, qty: "1", stock_action: "none" }] });
  assert.equal(cn.status, "posted");
  const log = await adminQuery("SELECT a.action, a.comment FROM approval_action a JOIN approval_request r ON r.id = a.request_id WHERE r.doc_id = $1 ORDER BY a.id", [cn.id]);
  assert.equal(log.at(-1)!.action, "auto_approved");
  assert.match(log.at(-1)!.comment, /nobody other than the person who raised it/);
});
