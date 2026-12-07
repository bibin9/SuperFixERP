// UAT look-only check, 7 Dec: warranty comeback on the job card, only a passed quality check lets a job be invoiced,
// and an upper limit on the odometer.
import "./env";
import crypto from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, changeStatus, saveCheckin, getJob } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { createJobCard } from "./helpers";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { issueToJobLine } from "../lib/services/stock";
import { createVehicle } from "../lib/services/customers";
import { runReport } from "../lib/services/reports";
import { MAX_ODOMETER_KM, optOdometer } from "../lib/validate";
import * as ws from "../lib/services/workshop";
import * as bl from "../lib/services/billing";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const key = () => crypto.randomUUID();
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let items: Record<string, string>, svc: Record<string, string>, cust: string, veh: string;

before(async () => {
  await resetTestDb(true);
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  await branchId("YAS");
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
});
after(async () => { await closePool(); });

let odo = 400000;
/** An approved job at YAS for Fatima's car (brake labour plus an oil filter), parts issued, In progress. */
async function workingJob() {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "test", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: items["FLT-OIL-90915"], qty: "1" });
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  odo += 10;
  const j = await createJobCard(priya, e.id, { odometer_in: String(odo) });
  const anil = await ctxFor("anil", "YAS");
  for (const l of await adminQuery("SELECT id, qty FROM job_line WHERE job_card_id = $1 AND line_type = 'part'", [j.id])) await issueToJobLine(anil, l.id, l.qty);
  await changeStatus(priya, j.id, "in_progress");
  return { jobId: j.id as string, docNo: j.docNo as string };
}
const qcCodes = async () => (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist' AND active ORDER BY sort")).map((r) => r.code as string);
async function qc(jobId: string, pass: boolean) {
  const codes = await qcCodes();
  await ws.recordQc(await ctxFor("khalid", "YAS"), jobId, Object.fromEntries(codes.map((c, i) => [c, !pass && i === 0 ? "failed" : "done"])), pass ? {} : { [codes[0]]: "pending" });
}
const status = async (jobId: string) => (await one("SELECT status FROM job_card WHERE id = $1", [jobId])).status;

test("UAT 7 Dec: a warranty comeback is recorded on the job card with the original job number, and shows on the comebacks report", async () => {
  const priya = await ctxFor("priya", "YAS");
  const first = await workingJob();
  const comeback = await workingJob();
  const base = { damage: "[]", odometer_in: "" };
  // Job type alone, no number: asked for it. A number that is not this car's job, or this job itself: refused.
  await rejects(saveCheckin(priya, comeback.jobId, { ...base, job_type: "warranty_comeback", original_job_no: "" }), "validation", /original job number/);
  await rejects(saveCheckin(priya, comeback.jobId, { ...base, job_type: "warranty_comeback", original_job_no: "YAS-JC-99999" }), "validation", /not found for this car/);
  await rejects(saveCheckin(priya, comeback.jobId, { ...base, job_type: "warranty_comeback", original_job_no: comeback.docNo }), "validation", /earlier job/);
  await rejects(saveCheckin(priya, comeback.jobId, { ...base, job_type: "spaceship" }), "validation", /Unknown job type/);
  // Lower case is accepted; the type and the link are saved and audited.
  await saveCheckin(priya, comeback.jobId, { ...base, job_type: "warranty_comeback", original_job_no: first.docNo.toLowerCase() });
  const j = await one("SELECT job_type, original_job_id FROM job_card WHERE id = $1", [comeback.jobId]);
  assert.equal(j.job_type, "warranty_comeback");
  assert.equal(j.original_job_id, first.jobId);
  assert.ok((await adminQuery("SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'job_type'", [comeback.jobId])).length);
  const view = await getJob(priya, comeback.jobId);
  assert.equal(view.job.original_job_no, first.docNo, "the job card names the original job");
  const owner = await ctxFor("saeed", "YAS");
  const rep = await runReport(owner, "comebacks", { from: "2000-01-01", to: "2100-01-01" } as never);
  assert.ok(rep.rows.some((r) => r.doc_no === comeback.docNo && r.original_job === first.docNo));
  // Saving the check-in again with nothing changed keeps it; choosing another type clears the link.
  await saveCheckin(priya, comeback.jobId, { ...base, job_type: "warranty_comeback", original_job_no: first.docNo });
  await saveCheckin(priya, comeback.jobId, { ...base, job_type: "repair", original_job_no: first.docNo });
  const k = await one("SELECT job_type, original_job_id FROM job_card WHERE id = $1", [comeback.jobId]);
  assert.equal(k.job_type, "repair");
  assert.equal(k.original_job_id, null);
  // A check-in saved without the job type fields (older form) leaves the type alone.
  await saveCheckin(priya, comeback.jobId, { ...base });
  assert.equal((await one("SELECT job_type FROM job_card WHERE id = $1", [comeback.jobId])).job_type, "repair");
  // Once the job has passed the quality check, the type no longer changes.
  await changeStatus(priya, comeback.jobId, "quality_check");
  await qc(comeback.jobId, true);
  await rejects(saveCheckin(priya, comeback.jobId, { ...base, job_type: "warranty_comeback", original_job_no: first.docNo }), "validation", /cannot be changed while the job is Ready/);
  // The technician cannot change it.
  const ramesh = await ctxFor("ramesh", "YAS");
  await rejects(saveCheckin(ramesh, first.jobId, { ...base, job_type: "internal" }), "forbidden");
});

test("UAT 7 Dec (HQ-0015): only the latest quality check counts, and a job is invoiced only when it passed", async () => {
  const priya = await ctxFor("priya", "YAS");
  const { jobId } = await workingJob();
  await changeStatus(priya, jobId, "quality_check");
  await qc(jobId, false);
  assert.equal(await status(jobId), "in_progress", "a failed check sends the job back to the workshop");
  await rejects(bl.postInvoice(priya, jobId, key()), "validation", /Ready/);
  // Even if the job were put at Ready some other way, the failed check stops the invoice.
  await adminQuery("UPDATE job_card SET status = 'ready' WHERE id = $1", [jobId]);
  const draft = await bl.invoiceDraft(priya, jobId);
  assert.ok(draft.checks.some((c) => !c.ok && /latest quality check failed/.test(c.text)));
  await rejects(bl.postInvoice(priya, jobId, key()), "validation", /latest quality check failed/);
  await adminQuery("UPDATE job_card SET status = 'in_progress' WHERE id = $1", [jobId]);
  // Fixed, checked again and passed: the latest check counts, so it can be invoiced; both checks stay as history.
  await changeStatus(priya, jobId, "quality_check");
  await qc(jobId, true);
  assert.equal(await status(jobId), "ready");
  const ok = await bl.invoiceDraft(priya, jobId);
  assert.ok(ok.checks.every((c) => c.ok), JSON.stringify(ok.checks.filter((c) => !c.ok)));
  await bl.postInvoice(priya, jobId, key());
  assert.equal(await status(jobId), "invoiced");
  const hist = await adminQuery("SELECT result FROM qc_check WHERE job_card_id = $1 ORDER BY checked_at DESC", [jobId]);
  assert.deepEqual(hist.map((r) => r.result), ["pass", "fail"]);
  // A job at Ready with no quality check at all is not invoiced either.
  const other = await workingJob();
  await adminQuery("UPDATE job_card SET status = 'ready' WHERE id = $1", [other.jobId]);
  await rejects(bl.postInvoice(priya, other.jobId, key()), "validation", /No quality check/);
});

test("UAT 7 Dec (HQ-0013): the odometer is capped at 2,000,000 km everywhere it is typed, and a wrong earlier reading can be corrected", async () => {
  const priya = await ctxFor("priya", "YAS");
  assert.equal(MAX_ODOMETER_KM, 2_000_000);
  assert.equal(optOdometer("2,000,000"), 2_000_000);
  assert.equal(optOdometer(""), null);
  assert.throws(() => optOdometer("5000000"), /too high/);
  assert.throws(() => optOdometer("12.5"), /whole number/);
  // Enquiry.
  await rejects(createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "x", source: "walk_in", odometer_in: "5000000" }), "validation", /too high/);
  const ok = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "x", source: "walk_in", odometer_in: "2000000" });
  assert.equal((await one("SELECT odometer_in FROM enquiry WHERE id = $1", [ok.id])).odometer_in, 2_000_000);
  // New car.
  const r = await createVehicle(priya, { owner_customer_id: cust, registered_in: "AUH", plate_code: "9", plate_number: "70013", make: "Toyota", model: "Camry", model_year: "2020", vin_missing_reason: "test", odometer: "5000000" }).catch((e) => e);
  assert.ok(r instanceof AppError && /too high/.test(r.message), String(r?.message ?? JSON.stringify(r)));
  // Check-in on the job card.
  const { jobId } = await workingJob();
  await rejects(saveCheckin(priya, jobId, { damage: "[]", odometer_in: "5000000" }), "validation", /too high/);
  // A job saved before the limit at 5,000,000 km (HQ-0013): the car's record is not stuck at that reading.
  await adminQuery("UPDATE job_card SET odometer_in = 5000000 WHERE id = $1", [jobId]);
  await adminQuery("UPDATE vehicle SET odometer = 5000000 WHERE id = $1", [veh]);
  await changeStatus(priya, jobId, "quality_check");
  await qc(jobId, true);
  const deliveryForm = {
    ...Object.fromEntries((await adminQuery("SELECT code FROM lookup_value WHERE list = 'delivery_checklist'")).map((x) => [`chk_${x.code}`, "on"])),
    old_parts: "none", received_by_name: "Fatima", odometer_out: "85000",
  };
  await adminQuery("UPDATE customer SET credit_limit = 100000, payment_terms_days = 30 WHERE id = $1", [cust]);
  await rejects(ws.deliver(priya, jobId, deliveryForm), "validation", /check-in odometer of 5,000,000 km is too high/);
  await saveCheckin(priya, jobId, { damage: "[]", odometer_in: "85000" });
  assert.equal((await one("SELECT odometer_in FROM job_card WHERE id = $1", [jobId])).odometer_in, 85000);
  assert.equal((await one("SELECT odometer FROM vehicle WHERE id = $1", [veh])).odometer, 85000, "the car's reading is corrected too");
  await rejects(ws.deliver(priya, jobId, { ...deliveryForm, odometer_out: "5000000" }), "validation", /between 0 and 2000000/);
  // Next visit: a normal reading above the corrected one is accepted.
  const next = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "x", source: "walk_in", odometer_in: "86000" });
  assert.ok(next.id);
});
