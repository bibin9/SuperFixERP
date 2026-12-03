/**
 * Third UAT report (3 Dec), "Additional checks before calling the full workflow complete": the six lifecycle
 * runs, end to end on fresh records, with the quantities, documents and history reconciled at each step.
 */
import "./env";
import crypto from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId, createJobCard } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, changeStatus } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { inbox, act } from "../lib/services/workflow";
import { issueToJobLine } from "../lib/services/stock";
import { postInvoice, recordReceipt, recordCreditRelease } from "../lib/services/billing";
import * as so from "../lib/services/stock-ops";
import * as pu from "../lib/services/purchasing";
import * as ws from "../lib/services/workshop";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const key = () => crypto.randomUUID();
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
const n = async (sql: string, p: unknown[] = []) => Number((await one(sql, p)).n);
let items: Record<string, string>, svc: Record<string, string>, YAS: string, QUS: string, cust: string, veh: string;

before(async () => {
  await resetTestDb(true);
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  YAS = await branchId("YAS"); QUS = await branchId("QUS");
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
});
after(async () => { await closePool(); });

const onHand = async (part: string, br = YAS) => Number((await one("SELECT on_hand FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [items[part], br])).on_hand);
const status = async (jobId: string) => (await one("SELECT status FROM job_card WHERE id = $1", [jobId])).status as string;
const qcAll = async (v: string) => Object.fromEntries((await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist'")).map((r) => [r.code, v]));
const delivery = async (jobId: string) => ({
  ...Object.fromEntries((await adminQuery("SELECT code FROM lookup_value WHERE list = 'delivery_checklist'")).map((r) => [`chk_${r.code}`, "on"])),
  old_parts: "none", received_by_name: "Fatima", odometer_out: String((await one("SELECT odometer_in FROM job_card WHERE id = $1", [jobId])).odometer_in + 1),
});

let odo = 700000;
/** A fresh enquiry → quotation → customer approval → job card (checked in), with the given labour and part lines. */
async function approvedJob(labour: string[], parts: [string, string][]) {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, service_asked: "lifecycle", source: "walk_in" });
  for (const s of labour) await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc[s] });
  for (const [p, q] of parts) await addEnquiryLine(priya, e.id, { line_type: "part", item_id: items[p], qty: q });
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  odo += 10;
  const j = await createJobCard(priya, e.id, { odometer_in: String(odo) });
  const lines = await adminQuery("SELECT id, line_type, item_id, qty, description FROM job_line WHERE job_card_id = $1 ORDER BY line_no", [j.id]);
  return { enquiryId: e.id as string, quoteId: qt.id as string, jobId: j.id as string, lines, priya };
}

test("1. approved stocked part: requested, issued once against the job (a repeated issue moves nothing), on the invoice", async () => {
  const { jobId, lines, priya } = await approvedJob(["BRK-FR"], [["FLT-OIL-90915", "2"]]);
  const part = lines.find((l) => l.line_type === "part")!;
  const ramesh = await ctxFor("ramesh", "YAS"), anil = await ctxFor("anil", "YAS"), khalid = await ctxFor("khalid", "YAS");
  // Work already under way (parts first applies before the start), as in the UAT run.
  await adminQuery("UPDATE job_card SET status = 'in_progress' WHERE id = $1", [jobId]);
  await ws.setAssignments(khalid, lines[0].id, [ramesh.userId]);
  assert.equal(await ws.requestPart(ramesh, jobId, { item_id: items["FLT-OIL-90915"], qty: "2" }), "open");
  let q = await so.storeQueue(anil);
  assert.equal(q.requests.find((r) => r.job_card_id === jobId)!.stage, "to_issue");
  const before0 = await onHand("FLT-OIL-90915");
  const k = key();
  const first = await issueToJobLine(anil, part.id, "2", k);
  const again = await issueToJobLine(anil, part.id, "2", k); // double press / retry of the same form
  assert.equal(first.duplicate, false); assert.equal(again.duplicate, true);
  await rejects(issueToJobLine(anil, part.id, "1", key()), "validation", /more than the line quantity/); // a new attempt beyond the line
  assert.equal(await onHand("FLT-OIL-90915"), before0 - 2);
  assert.equal(await n("SELECT count(*) n FROM stock_move WHERE job_line_id = $1 AND move_type = 'issue'", [part.id]), 1);
  assert.equal((await one("SELECT issued_qty FROM job_line WHERE id = $1", [part.id])).issued_qty, "2.000");
  // The technician's request is closed by the issue, so it does not linger in the queue.
  q = await so.storeQueue(anil);
  assert.ok(!q.requests.some((r) => r.job_card_id === jobId));
  assert.ok(!q.toIssue.some((r) => r.job_line_id === part.id));
  assert.equal((await one("SELECT status FROM part_request WHERE job_card_id = $1", [jobId])).status, "issued");
  await ws.clock(ramesh, lines[0].id, "clock_in", { confirmSwitch: true });
  await ws.clock(ramesh, lines[0].id, "clock_out"); // Work finished on My jobs
  await changeStatus(priya, jobId, "quality_check");
  assert.equal(await ws.recordQc(khalid, jobId, await qcAll("done"), {}), true);
  const inv = await postInvoice(priya, jobId, key());
  const il = await one("SELECT qty FROM sales_invoice_line WHERE invoice_id = $1 AND job_line_id = $2", [inv.id, part.id]);
  assert.equal(Number(il.qty), 2);
});

test("2a. shortage filled by a branch transfer: requested 3, 2 on hand, 1 transferred and received, 3 issued, 0 outstanding", async () => {
  const anil = await ctxFor("anil", "YAS");
  const freeYas = await onHand("BRK-PAD-FR-LC");
  const need = String(freeYas + 1);
  const { jobId, lines } = await approvedJob(["BRK-FR"], [["BRK-PAD-FR-LC", need]]);
  const part = lines.find((l) => l.line_type === "part")!;
  const sc = await one("SELECT id, qty, back_ordered FROM stock_commitment WHERE job_line_id = $1", [part.id]);
  assert.equal(Number(sc.back_ordered), 1);
  const t = await so.requestFromBranch(anil, sc.id, QUS);
  for (const task of (await inbox(await ctxFor("omar", "QUS"))).filter((x) => x.doc_id === t.id)) await act(await ctxFor("omar", "QUS"), task.task_id, "approved");
  await so.dispatchTransfer(await ctxFor("omar", "QUS"), t.id);
  await so.receiveTransfer(anil, t.id, {});
  assert.equal(Number((await one("SELECT back_ordered FROM stock_commitment WHERE id = $1", [sc.id])).back_ordered), 0);
  await issueToJobLine(anil, part.id, need, key());
  const l = await one("SELECT qty, issued_qty FROM job_line WHERE id = $1", [part.id]);
  assert.equal(Number(l.qty), Number(need)); assert.equal(Number(l.issued_qty), Number(need));
  assert.equal(await n("SELECT coalesce(sum(qty_out),0) n FROM stock_move WHERE job_line_id = $1", [part.id]), Number(need));
  assert.equal((await one("SELECT status FROM stock_commitment WHERE id = $1", [sc.id])).status, "issued");
  void jobId;
});

test("2b. shortage filled by purchasing: requested 20, 16 on hand, PO for 4 received, 20 issued, 0 outstanding", async () => {
  const anil = await ctxFor("anil", "YAS");
  const { lines } = await approvedJob([], [["TYR-2656517", "20"]]);
  const part = lines[0];
  const sc = await one("SELECT id, back_ordered FROM stock_commitment WHERE job_line_id = $1", [part.id]);
  const short = Number(sc.back_ordered);
  assert.ok(short > 0);
  const po = await pu.raisePoForBackOrder(anil, sc.id);
  await adminQuery("UPDATE po_line SET unit_price = 280, net_amount = 280 * qty, vat_amount = 14 * qty, line_total = 294 * qty WHERE po_id = $1", [po.id]);
  await pu.submitPo(anil, po.id);
  for (const task of (await inbox(await ctxFor("yousef", "YAS"))).filter((x) => x.doc_id === po.id)) await act(await ctxFor("yousef", "YAS"), task.task_id, "approved");
  const pl = await one("SELECT id, qty FROM po_line WHERE po_id = $1", [po.id]);
  assert.equal(Number(pl.qty), short);
  const k = key();
  await pu.receiveGoods(anil, po.id, { qty: { [pl.id]: String(short) }, request_key: k });
  await pu.receiveGoods(anil, po.id, { qty: { [pl.id]: String(short) }, request_key: k }); // retried receipt
  assert.equal(await n("SELECT coalesce(sum(gl.qty),0) n FROM grn_line gl WHERE gl.po_line_id = $1", [pl.id]), short);
  assert.equal(Number((await one("SELECT back_ordered FROM stock_commitment WHERE id = $1", [sc.id])).back_ordered), 0);
  await issueToJobLine(anil, part.id, "20", key());
  assert.equal(Number((await one("SELECT issued_qty FROM job_line WHERE id = $1", [part.id])).issued_qty), 20);
});

test("3. quality check fails with a reason, goes back to the technician, then passes on the retest", async () => {
  const { jobId, lines, priya } = await approvedJob(["BRK-FR"], []);
  const ramesh = await ctxFor("ramesh", "YAS"), khalid = await ctxFor("khalid", "YAS");
  await ws.setAssignments(khalid, lines[0].id, [ramesh.userId]);
  await ws.clock(ramesh, lines[0].id, "clock_in", { confirmSwitch: true });
  await ws.clock(ramesh, lines[0].id, "clock_out");
  await changeStatus(priya, jobId, "quality_check");
  await rejects(ws.recordQc(khalid, jobId, { ...(await qcAll("done")), road_test: "failed" }, {}), "validation", /Say what failed/);
  assert.equal(await ws.recordQc(khalid, jobId, { ...(await qcAll("done")), road_test: "failed" }, { road_test: "Brake judder at 80 km/h" }), false);
  assert.equal(await status(jobId), "in_progress");
  // The technician sees the failed item on My jobs and can clock in again for the rework.
  const mine = (await ws.myJobs(ramesh)).find((x) => x.line_id === lines[0].id)!;
  assert.ok(mine.qcFailed.some((f: { label: string; note?: string }) => /Brake judder/.test(f.note ?? "")));
  assert.equal(mine.rework, true, "Codex UAT, 3 Dec: shown as rework required, not as work finished");
  await ws.clock(ramesh, lines[0].id, "clock_in", { confirmSwitch: true });
  assert.equal((await ws.myJobs(ramesh)).find((x) => x.line_id === lines[0].id)!.rework, false);
  await ws.clock(ramesh, lines[0].id, "clock_out");
  assert.equal((await ws.myJobs(ramesh)).find((x) => x.line_id === lines[0].id)!.rework, false, "rework finished: the branch checks again");
  await changeStatus(priya, jobId, "quality_check");
  assert.equal(await ws.recordQc(khalid, jobId, await qcAll("done"), {}), true);
  assert.equal(await status(jobId), "ready");
  const qc = await adminQuery("SELECT result FROM qc_check WHERE job_card_id = $1 ORDER BY checked_at", [jobId]);
  assert.deepEqual(qc.map((r) => r.result), ["fail", "pass"]);
});

test("4. two technicians: one finishing their line leaves the other one's work running", async () => {
  const { jobId, lines } = await approvedJob(["BRK-FR", "OIL-QK"], []);
  const ramesh = await ctxFor("ramesh", "YAS"), arjun = await ctxFor("arjun", "YAS"), khalid = await ctxFor("khalid", "YAS");
  await ws.setAssignments(khalid, lines[0].id, [ramesh.userId]);
  await ws.setAssignments(khalid, lines[1].id, [arjun.userId]);
  await ws.clock(ramesh, lines[0].id, "clock_in", { confirmSwitch: true });
  await ws.clock(arjun, lines[1].id, "clock_in", { confirmSwitch: true });
  await ws.clock(ramesh, lines[0].id, "clock_out");
  const state = await ws.boardWorkState(khalid, jobId);
  assert.deepEqual(state?.working, [arjun.fullName]);
  assert.equal(state?.allDone, false);
  assert.equal((await ws.myJobs(arjun)).find((x) => x.line_id === lines[1].id)!.state, "working");
  assert.equal((await ws.myJobs(ramesh)).find((x) => x.line_id === lines[0].id)!.state, "done");
  assert.equal(await n("SELECT count(*) n FROM job_assignment WHERE job_line_id = $1", [lines[1].id]), 1);
});

test("5. partial payment: the car cannot leave with money owing; a branch user cannot release it; the manager can; it closes once paid", async () => {
  const { jobId, priya } = await approvedJob(["BRK-FR"], []);
  await changeStatus(priya, jobId, "in_progress");
  await changeStatus(priya, jobId, "quality_check");
  await ws.recordQc(await ctxFor("khalid", "YAS"), jobId, await qcAll("done"), {});
  const inv = await postInvoice(priya, jobId, key());
  const total = Number((await one("SELECT grand_total FROM sales_invoice WHERE id = $1", [inv.id])).grand_total);
  await recordReceipt(priya, { invoice_id: inv.id, method: "cash", amount: "50.00", idempotency_key: key() });
  await rejects(ws.deliver(priya, jobId, await delivery(jobId)), "validation", /still owed/);
  await rejects(recordCreditRelease(priya, jobId, "Pays tomorrow"), "forbidden");
  await recordCreditRelease(await ctxFor("yousef", "YAS"), jobId, "Pays tomorrow, regular customer");
  await ws.deliver(priya, jobId, await delivery(jobId));
  const d = await one("SELECT release_basis, balance_at_release FROM delivery WHERE job_card_id = $1", [jobId]);
  assert.equal(d.release_basis, "credit_release"); assert.equal(Number(d.balance_at_release), Number((total - 50).toFixed(2)));
  assert.equal(await status(jobId), "invoiced"); // handed over, still owing
  await recordReceipt(priya, { invoice_id: inv.id, method: "cash", amount: (total - 50).toFixed(2), idempotency_key: key() });
  assert.equal(await status(jobId), "closed");
});

test("6. retries on fresh data: approval, invoice, receipt and handover pressed twice make one of each", async () => {
  const { jobId, quoteId, enquiryId, priya } = await approvedJob(["BRK-FR"], []);
  // Approval recorded again: no second job card, no extra lines.
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [quoteId]);
  await recordDecisionsByStaff(priya, quoteId, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null).catch((e) => assert.ok(e instanceof AppError));
  await createJobCard(priya, enquiryId, {}).catch((e) => assert.ok(e instanceof AppError));
  assert.equal(await n("SELECT count(*) n FROM job_card WHERE enquiry_id = $1", [enquiryId]), 1);
  assert.equal(await n("SELECT count(*) n FROM job_line WHERE job_card_id = $1 AND NOT removed", [jobId]), 1);
  await changeStatus(priya, jobId, "in_progress");
  await changeStatus(priya, jobId, "quality_check");
  await ws.recordQc(await ctxFor("khalid", "YAS"), jobId, await qcAll("done"), {});
  const ki = key();
  const [a, b] = await Promise.all([postInvoice(priya, jobId, ki), postInvoice(priya, jobId, ki)]);
  assert.equal(a.id, b.id);
  assert.equal(await n("SELECT count(*) n FROM sales_invoice WHERE job_card_id = $1", [jobId]), 1);
  const total = (await one("SELECT grand_total FROM sales_invoice WHERE id = $1", [a.id])).grand_total;
  const kr = key();
  const [r1, r2] = await Promise.all([1, 2].map(() => recordReceipt(priya, { invoice_id: a.id, method: "cash", amount: total, idempotency_key: kr })));
  assert.equal(r1.id, r2.id);
  assert.equal(await n("SELECT count(*) n FROM receipt WHERE idempotency_key = $1", [kr]), 1);
  assert.equal((await one("SELECT paid_amount FROM sales_invoice WHERE id = $1", [a.id])).paid_amount, total);
  await ws.deliver(priya, jobId, await delivery(jobId));
  await rejects(ws.deliver(priya, jobId, await delivery(jobId)), "validation");
  assert.equal(await n("SELECT count(*) n FROM delivery WHERE job_card_id = $1", [jobId]), 1);
  assert.equal(await status(jobId), "closed");
  // Books balance and the history has one entry per step.
  assert.equal((await adminQuery("SELECT journal_id FROM journal_line GROUP BY journal_id, branch_id HAVING sum(debit) <> sum(credit)")).length, 0);
  assert.equal(await n("SELECT count(*) n FROM audit_log WHERE entity_id = $1 AND action = 'delivered'", [jobId]), 1);
});
