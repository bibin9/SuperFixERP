// Prepares the YAS jobs that tests/uat/uat-7dec-fixes.mjs works on, on a fresh demo database (after npm run db:reset).
// Run: TEST_DB_NAME=superfix npx tsx tests/uat/seed-7dec-fixes.ts, then pass the JSON after SEED= as SEED.
//   draft      a job card made from the customer's approval on Fatima's car (77120), not checked in yet
//   qc         a job at Quality check (labour only)
//   bigOdo     a job at Ready whose check-in odometer was saved as 5,000,000 km before the limit (as HQ-0013)
//   failedQc   a job put at Ready although its latest quality check failed (the HQ-0015 question)
import "../env";
import { adminQuery, id, createJobCard } from "../helpers";
import { closePool } from "../../lib/db";
import { ctxFor } from "../../lib/ctx-helper";
import { addEnquiryLine, changeStatus } from "../../lib/services/jobs";
import { createEnquiry, createJobCard as createDraftJobCard } from "../../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../../lib/services/quotations";
import * as ws from "../../lib/services/workshop";
import { id as rowId } from "../helpers";
import "../../lib/services/workflow-handlers";
(async () => {
  const svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  const cust = await id("customer", "first_name = $1", ["Fatima"]);
  const veh = await id("vehicle", "plate_number = $1", ["77120"]);
  const priya = await ctxFor("priya", "YAS");
  const codes = (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist' AND active ORDER BY sort")).map((r) => r.code as string);
  let odo = 92000;
  const approved = async (what: string, draft = false) => {
    const e = await createEnquiry(priya, { follow_up_at: "2026-12-07T10:00", customer_id: cust, vehicle_id: veh, service_asked: what, source: "walk_in" });
    await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
    const qt = await saveQuotation(priya, e.id, {});
    await sendQuotation(priya, qt.id);
    const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
    await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
    const conv = (await adminQuery("SELECT converted_job_id FROM enquiry WHERE id = $1", [e.id]))[0]?.converted_job_id;
    if (conv) {
      if (!draft) await adminQuery("UPDATE job_card SET checked_in_at = now(), odometer_in = $2 WHERE id = $1", [conv, (odo += 10)]);
      return conv as string;
    }
    const j = draft ? await createDraftJobCard(priya, e.id, {}) : await createJobCard(priya, e.id, { odometer_in: String((odo += 10)) });
    return j.id as string;
  };
  const ramesh = await rowId("app_user", "username = $1", ["ramesh"]);
  const yousef = await ctxFor("yousef", "YAS");
  // Ramesh does the labour on every job, so the technician sees each one; work is marked finished before the quality check.
  const assign = async (j: string) => { for (const l of await adminQuery("SELECT id FROM job_line WHERE job_card_id = $1 AND line_type = 'labour'", [j])) await ws.setAssignments(yousef, l.id, [ramesh]); };
  const finish = async (j: string) => { await assign(j); await changeStatus(priya, j, "in_progress"); await ws.markWorkComplete(yousef, j); };
  const draft = await approved("Brakes squeal again after the last repair", true);
  await assign(draft);
  const qc = await approved("Front brakes");
  await finish(qc);
  await changeStatus(priya, qc, "quality_check");
  const bigOdo = await approved("Brake check");
  await finish(bigOdo);
  await changeStatus(priya, bigOdo, "quality_check");
  await ws.recordQc(await ctxFor("yousef", "YAS"), bigOdo, Object.fromEntries(codes.map((c) => [c, "done"])), {});
  await adminQuery("UPDATE job_card SET odometer_in = 5000000 WHERE id = $1", [bigOdo]);
  const failedQc = await approved("Brake noise");
  await finish(failedQc);
  await changeStatus(priya, failedQc, "quality_check");
  await ws.recordQc(await ctxFor("yousef", "YAS"), failedQc, Object.fromEntries(codes.map((c, i) => [c, i === 0 ? "failed" : "done"])), { [codes[0]]: "pending" });
  await adminQuery("UPDATE job_card SET status = 'ready' WHERE id = $1", [failedQc]);
  const no = async (j: string) => (await adminQuery("SELECT doc_no FROM job_card WHERE id = $1", [j]))[0].doc_no;
  console.log("SEED=" + JSON.stringify({ draft, qc, bigOdo, failedQc, draftNo: await no(draft), qcNo: await no(qc), bigOdoNo: await no(bigOdo), failedQcNo: await no(failedQc) }));
  await closePool();
})();
