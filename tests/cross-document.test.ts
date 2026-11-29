import "./env";
import crypto from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { addEnquiryLine, addJobLine, changeStatus } from "../lib/services/jobs";
import { createEnquiry, createJobCard } from "../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff, submitPublicDecisions } from "../lib/services/quotations";
import { postInvoice } from "../lib/services/billing";
import { reviseAtBilling } from "../lib/services/billing-quick";
import { closePartRequest } from "../lib/services/stock-ops";
import * as ws from "../lib/services/workshop";
import * as pu from "../lib/services/purchasing";
import { inbox, act } from "../lib/services/workflow";
import { AppError } from "../lib/errors";

/**
 * Cross-document tests: one document is issued (a quotation sent, a job card made, a receipt form
 * opened), then the record behind it moves on, and the old document is used afterwards. Each screen's
 * own tests pass; these check the documents stay in step with each other.
 */

const rejects = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code);
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let svc: Record<string, string>, items: Record<string, string>, cust: string, veh: string;

before(async () => {
  await resetTestDb(true);
  svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
});
after(async () => { await closePool(); });

let odo = 500000;
const qLines = (qid: string) => adminQuery("SELECT id, job_line_id, description, decision FROM quotation_line WHERE quotation_id = $1 ORDER BY line_no", [qid]);
const status = async (jobId: string) => (await one("SELECT status FROM job_card WHERE id = $1", [jobId])).status;

/** A labour-only job, approved in person and made into a job card at Approved. */
async function approvedJob() {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "test", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  const q = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, q.id);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries((await qLines(q.id)).map((l) => [l.id, "approved"])), "in_person", null);
  odo += 10;
  const j = await createJobCard(priya, e.id, { odometer_in: String(odo) });
  return { priya, enqId: e.id as string, jobId: j.id as string };
}

/** Extra work added on the job and sent to the customer as a revised quotation (left unanswered). */
async function sendExtraWork(priya: Awaited<ReturnType<typeof ctxFor>>, enqId: string, jobId: string) {
  const line = await addJobLine(priya, jobId, { line_type: "labour", service_id: svc["OIL-QK"] });
  const q = await saveQuotation(priya, enqId, {});
  const { token } = await sendQuotation(priya, q.id);
  return { lineId: line.id, qid: q.id, token };
}

async function toReady(priya: Awaited<ReturnType<typeof ctxFor>>, jobId: string) {
  await changeStatus(priya, jobId, "in_progress");
  await changeStatus(priya, jobId, "quality_check");
  const codes = (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist'")).map((r) => r.code);
  await ws.recordQc(await ctxFor("khalid", "YAS"), jobId, Object.fromEntries(codes.map((c) => [c, "done"])), {});
}

test("a revised quotation left on WhatsApp cannot be approved by the customer after the job is invoiced; staff can still decline it", async () => {
  const { priya, enqId, jobId } = await approvedJob();
  const x = await sendExtraWork(priya, enqId, jobId);
  await toReady(priya, jobId);
  await postInvoice(await ctxFor("priya", "YAS"), jobId, crypto.randomUUID(), {});
  assert.equal(await status(jobId), "invoiced");

  const ql = (await qLines(x.qid)).filter((l) => l.decision === "pending");
  await rejects(submitPublicDecisions(x.token, Object.fromEntries(ql.map((l) => [l.id, "approved"]))), "conflict");
  assert.equal((await one("SELECT approval_status FROM job_line WHERE id = $1", [x.lineId])).approval_status, "pending", "nothing was approved on the billed job");
  assert.equal(Number((await one("SELECT count(*) n FROM stock_commitment WHERE job_line_id = $1", [x.lineId])).n), 0);

  // The advisor clears the leftover with the customer's answer.
  await recordDecisionsByStaff(priya, x.qid, Object.fromEntries(ql.map((l) => [l.id, "declined"])), "phone", "Customer does not want it now");
  assert.equal((await one("SELECT approval_status FROM job_line WHERE id = $1", [x.lineId])).approval_status, "deferred");
});

test("editing lines on the invoice form does not approve extra work that is still waiting for the customer", async () => {
  const { priya, enqId, jobId } = await approvedJob();
  const x = await sendExtraWork(priya, enqId, jobId);
  await toReady(priya, jobId);
  const first = (await adminQuery("SELECT id FROM job_line WHERE job_card_id = $1 AND approval_status = 'approved' ORDER BY line_no", [jobId]))[0];

  await rejects(reviseAtBilling(priya, jobId, { [first.id]: { qty: "2" } }), "validation");
  assert.equal((await one("SELECT approval_status FROM job_line WHERE id = $1", [x.lineId])).approval_status, "pending");
  assert.equal((await one("SELECT status FROM quotation WHERE id = $1", [x.qid])).status, "sent", "the customer's quotation is untouched");

  // Once the customer has answered (here: approved by phone), the till edit goes through as before.
  await recordDecisionsByStaff(priya, x.qid, Object.fromEntries((await qLines(x.qid)).filter((l) => l.decision === "pending").map((l) => [l.id, "approved"])), "phone", "Yes, do it");
  const r = await reviseAtBilling(priya, jobId, { [first.id]: { qty: "2" } });
  assert.equal(r.changed, 1);
});

test("cancelling a job closes its open part requests and extra-work reports; a closed request cannot be re-closed", async () => {
  const { priya, jobId } = await approvedJob();
  const tech = await ctxFor("ramesh", "YAS");
  const labour = (await adminQuery("SELECT id FROM job_line WHERE job_card_id = $1", [jobId]))[0];
  await ws.setAssignments(priya, labour.id, [await id("app_user", "username = $1", ["ramesh"])]);
  await ws.requestPart(tech, jobId, { description: "Brake hose" });
  await ws.reportExtraWork(tech, jobId, { description: "Rear pads worn" });

  const yousef = await ctxFor("yousef", "YAS");
  await changeStatus(yousef, jobId, "cancelled", { reason: "Customer took the car" });
  const pr = await one("SELECT id, status FROM part_request WHERE job_card_id = $1", [jobId]);
  assert.equal(pr.status, "cancelled", "the store queue no longer shows it");
  assert.equal((await one("SELECT status FROM extra_work_report WHERE job_card_id = $1", [jobId])).status, "dismissed");
  await rejects(closePartRequest(await ctxFor("anil", "YAS"), pr.id, "issued"), "validation");
  assert.equal((await one("SELECT status FROM part_request WHERE id = $1", [pr.id])).status, "cancelled");
});

test("an invoiced job cannot be closed by hand while it is unpaid and not handed over", async () => {
  const { priya, jobId } = await approvedJob();
  await toReady(priya, jobId);
  await postInvoice(priya, jobId, crypto.randomUUID(), {});
  await rejects(changeStatus(await ctxFor("yousef", "YAS"), jobId, "closed", { reason: "tidy up" }), "validation");
  assert.equal(await status(jobId), "invoiced");
});

test("pressing Receive twice on the same goods-received form books the goods once", async () => {
  const anil = await ctxFor("anil", "YAS");
  const supplier = await id("supplier", "code = $1", ["AGMC"]);
  const item = items["FLT-OIL-90915"];
  const po = await pu.createPo(anil, { supplier_id: supplier });
  await pu.addPoLine(anil, po.id, { item_id: item, qty: "10", unit_price: "20" });
  if ((await pu.submitPo(anil, po.id)) !== "approved") {
    const y = await ctxFor("yousef", "YAS"); for (const t of (await inbox(y)).filter((x) => x.doc_type === "purchase_order")) await act(y, t.task_id, "approved");
  }
  const pl = await one("SELECT id FROM po_line WHERE po_id = $1", [po.id]);
  const onHand = async () => Number((await one("SELECT on_hand FROM stock_balance WHERE item_id = $1 AND branch_id = (SELECT id FROM branch WHERE code = 'YAS')", [item])).on_hand);
  const before = await onHand();
  const key = crypto.randomUUID();
  const form = { qty: { [pl.id]: "4" }, request_key: key };
  const [a, b] = await Promise.all([pu.receiveGoods(anil, po.id, form), pu.receiveGoods(anil, po.id, form).catch((e) => e)]);
  const again = await pu.receiveGoods(anil, po.id, form);
  assert.equal(again.id, a.id);
  if (!(b instanceof AppError)) assert.equal(b.id, a.id);
  assert.equal(await onHand(), before + 4);
  assert.equal(Number((await one("SELECT received_qty FROM po_line WHERE id = $1", [pl.id])).received_qty), 4);
  assert.equal(Number((await one("SELECT count(*) n FROM grn WHERE po_id = $1", [po.id])).n), 1);
  // A different quantity under the same key is refused rather than booked.
  await rejects(pu.receiveGoods(anil, po.id, { qty: { [pl.id]: "2" }, request_key: key }), "conflict");
});
