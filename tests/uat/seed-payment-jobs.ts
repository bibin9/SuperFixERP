// Prepares 4 invoiced YAS jobs with open balances on the app database (after npm run db:reset), for
// tests/uat/payment-methods.mjs. Run: TEST_DB_NAME=superfix npx tsx tests/uat/seed-payment-jobs.ts, then pass the JSON after JOBS= as JOBS.
import "../env";
import crypto from "node:crypto";
import { adminQuery, id, createJobCard } from "../helpers";
import { closePool } from "../../lib/db";
import { ctxFor } from "../../lib/ctx-helper";
import { addEnquiryLine, changeStatus } from "../../lib/services/jobs";
import { createEnquiry } from "../../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../../lib/services/quotations";
import { issueToJobLine } from "../../lib/services/stock";
import * as ws from "../../lib/services/workshop";
import * as bl from "../../lib/services/billing";
import "../../lib/services/workflow-handlers";
(async () => {
  const items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  const svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  const cust = await id("customer", "first_name = $1", ["Fatima"]);
  const veh = await id("vehicle", "plate_number = $1", ["77120"]);
  const out = [];
  let odo = 600000;
  for (let i = 0; i < 4; i++) {
    const priya = await ctxFor("priya", "YAS");
    const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "payment test", source: "walk_in" });
    await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
    const qt = await saveQuotation(priya, e.id, {});
    await sendQuotation(priya, qt.id);
    const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
    await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
    odo += 10;
    const j = await createJobCard(priya, e.id, { odometer_in: String(odo) });
    await changeStatus(priya, j.id, "in_progress");
    await changeStatus(priya, j.id, "quality_check");
    const codes = (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist'")).map((r) => r.code);
    await ws.recordQc(await ctxFor("yousef", "YAS"), j.id, Object.fromEntries(codes.map((c) => [c, "done"])), {});
    const inv = await bl.postInvoice(priya, j.id, crypto.randomUUID());
    out.push({ jobId: j.id, invoiceId: (inv as { id: string }).id });
  }
  console.log("JOBS=" + JSON.stringify(out));
  await closePool();
})().catch((e) => { console.error(e); process.exit(1); });
