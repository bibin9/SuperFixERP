// "I don't know what to do next on the job card" (UAT, 1 Dec 2026): the counter answer without a WhatsApp
// message, the delay reason given in the quality check itself, and the Next step box following the quotation.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, addJobLine, changeStatus } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { createJobCard } from "./helpers";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import * as ws from "../lib/services/workshop";
import { quoteStep } from "../lib/next-step";

let cust: string, veh: string, svc: string;
before(async () => {
  await resetTestDb(true);
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
  svc = (await adminQuery("SELECT id FROM service WHERE code = 'DIAG'"))[0].id;
});
after(async () => { await closePool(); });

const all = async (qid: string, d: "approved" | "declined" = "approved") =>
  Object.fromEntries((await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qid])).map((l) => [l.id, d]));

test("customer at the counter: the answer is recorded without sending the quotation first", async () => {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "diag", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc });
  const qt = await saveQuotation(priya, e.id, {});
  assert.equal(qt.status, "ready_to_send");
  // The customer's link is never a way round it: only staff channels may answer an unsent quotation.
  await recordDecisionsByStaff(priya, qt.id, await all(qt.id), "in_person", null);
  const q = (await adminQuery("SELECT status, sent_at FROM quotation WHERE id = $1", [qt.id]))[0];
  assert.equal(q.status, "approved");
  assert.ok(q.sent_at, "counted as sent when the customer answered");
  // The answer makes the job card at once (UAT, 2 Dec).
  assert.equal((await adminQuery("SELECT status FROM enquiry WHERE id = $1", [e.id]))[0].status, "converted");
  // A second answer on the same quotation is refused as before.
  await assert.rejects(recordDecisionsByStaff(priya, qt.id, await all(qt.id), "in_person", null), (x: unknown) => x instanceof AppError && x.code === "conflict");
});

test("a quotation waiting for the manager cannot take the customer's answer yet", async () => {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "diag", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc });
  const total = Number((await adminQuery("SELECT sum(qty * unit_price) t FROM job_line WHERE enquiry_id = $1", [e.id]))[0].t);
  const qt = await saveQuotation(priya, e.id, { doc_discount: (total * 0.3).toFixed(2) });
  assert.equal(qt.status, "pending_internal_approval");
  await assert.rejects(recordDecisionsByStaff(priya, qt.id, await all(qt.id), "in_person", null), /manager approval/);
});

test("late job at quality check: the delay reason given in the check lets it pass, and is kept", async () => {
  const priya = await ctxFor("priya", "YAS"), khalid = await ctxFor("khalid", "YAS"), ramesh = await ctxFor("ramesh", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "diag", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc });
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  await recordDecisionsByStaff(priya, qt.id, await all(qt.id), "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "500000" });
  const line = (await adminQuery("SELECT id FROM job_line WHERE job_card_id = $1", [job.id]))[0].id;
  await ws.setAssignments(khalid, line, [ramesh.userId]);
  await ws.clock(ramesh, line, "clock_in");
  await ws.clock(ramesh, line, "clock_out"); // the work is finished before the quality check (UAT, 3 Dec)
  await changeStatus(priya, job.id, "quality_check");
  await adminQuery("UPDATE job_card SET promised_at = now() - interval '1 hour', delay_reason = NULL WHERE id = $1", [job.id]);
  const items = (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist' AND active")).map((r) => r.code as string);
  const done = Object.fromEntries(items.map((c) => [c, "done"]));
  await assert.rejects(ws.recordQc(khalid, job.id, done, {}), /delay reason in the quality check form/);
  await assert.rejects(ws.recordQc(khalid, job.id, done, {}, "", "Made up reason"), /from the list/);
  const reason = (await adminQuery("SELECT name_en FROM lookup_value WHERE list = 'delay_reason' AND active ORDER BY sort LIMIT 1"))[0].name_en;
  assert.equal(await ws.recordQc(khalid, job.id, done, {}, "", reason), true);
  assert.deepEqual(await adminQuery("SELECT status, delay_reason FROM job_card WHERE id = $1", [job.id]), [{ status: "ready", delay_reason: reason }]);
});

test("Next step follows the quotation: quote, manager, change, send, wait", () => {
  const pending = [{ id: "l1", description: "Brake pads" }];
  const base = { pending, approvals: [], canEdit: true, canApprove: false, isJob: true, canSave: true };
  const ql = (decision: string) => [{ job_line_id: "l1", decision }];
  assert.equal(quoteStep({ ...base, q: null, quoteLines: [], pending: [] }), null);
  // Extra work added but not on any open quotation yet: quote it, not "waiting for the customer".
  assert.equal(quoteStep({ ...base, q: { status: "approved", doc_no: "Q-1" }, quoteLines: [] })!.title, "Quote the extra work");
  assert.equal(quoteStep({ ...base, q: { status: "sent", doc_no: "Q-2" }, quoteLines: [] })!.title, "Quote the extra work");
  assert.match(quoteStep({ ...base, q: { status: "expired", doc_no: "Q-2" }, quoteLines: ql("pending") })!.hint, /expired/);
  assert.equal(quoteStep({ ...base, q: { status: "pending_internal_approval", doc_no: "Q-3" }, quoteLines: ql("pending") })!.title, "Waiting for manager approval");
  const back = quoteStep({ ...base, q: { status: "draft", doc_no: "Q-3" }, quoteLines: ql("pending"), approvals: [{ action: "rejected", full_name: "Yousef", comment: "5% at most" }] })!;
  assert.equal(back.title, "Change the quotation and save it again");
  assert.match(back.hint, /Yousef did not approve Q-3: "5% at most"/);
  const send = quoteStep({ ...base, q: { status: "ready_to_send", doc_no: "Q-4" }, quoteLines: ql("pending") })!;
  assert.equal(send.title, "Send the extra work to the customer");
  assert.ok(send.links.some((l) => l.href === "#record-answer"), "counter answer offered before sending");
  assert.equal(quoteStep({ ...base, q: { status: "sent", doc_no: "Q-4" }, quoteLines: ql("pending") })!.title, "Wait for the customer's answer");
  // Without edit rights: no buttons, and it says who does it.
  const ro = quoteStep({ ...base, canEdit: false, q: { status: "ready_to_send", doc_no: "Q-4" }, quoteLines: ql("pending") })!;
  assert.equal(ro.links.length, 0);
  assert.match(ro.hint, /service advisor/);
});

test("extra work found: the line added for the technician's report closes it as quoted", async () => {
  const priya = await ctxFor("priya", "YAS"), khalid = await ctxFor("khalid", "YAS"), ramesh = await ctxFor("ramesh", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "diag", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc });
  const qt = await saveQuotation(priya, e.id, {});
  await recordDecisionsByStaff(priya, qt.id, await all(qt.id), "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "500000" });
  const line = (await adminQuery("SELECT id FROM job_line WHERE job_card_id = $1", [job.id]))[0].id;
  await ws.setAssignments(khalid, line, [ramesh.userId]);
  await ws.clock(ramesh, line, "clock_in");
  const rep = await ws.reportExtraWork(ramesh, job.id, { description: "Front brake discs worn", line_id: line });
  // An unknown report is refused, and nothing is added.
  await assert.rejects(addJobLine(priya, job.id, { line_type: "labour", service_id: svc, report_id: "00000000-0000-0000-0000-000000000000" }), /not on this job/);
  await addJobLine(priya, job.id, { line_type: "labour", service_id: svc, report_id: rep });
  const x = (await adminQuery("SELECT status, handled_note FROM extra_work_report WHERE id = $1", [rep]))[0];
  assert.equal(x.status, "quoted");
  assert.match(x.handled_note, /^Added under Job lines: /);
  // Adding more for the same report later does not fail.
  await addJobLine(priya, job.id, { line_type: "labour", service_id: svc, report_id: rep });
  assert.equal(Number((await adminQuery("SELECT count(*) n FROM job_line WHERE job_card_id = $1 AND NOT removed", [job.id]))[0].n), 3);
});
