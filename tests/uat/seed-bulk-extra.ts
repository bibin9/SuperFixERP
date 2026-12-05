// Seeds data for tests/uat/bulk-select-extra.mjs on the app database, after npm run db:reset.
// Run: TEST_DB_NAME=superfix npx tsx tests/uat/seed-bulk-extra.ts
// It makes a YAS job short of two parts (for the Raise purchase order
// lines bar), two transfer requests YAS from QUS (two items in the approvals inbox, then a transfer receipt with two
// lines), and a price request with two lines and quotes from two suppliers. Prints SEED=<json>.
import "../env";
import { adminQuery, id, createJobCard } from "../helpers";
import { closePool } from "../../lib/db";
import { ctxFor } from "../../lib/ctx-helper";
import { addEnquiryLine } from "../../lib/services/jobs";
import { createEnquiry } from "../../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../../lib/services/quotations";
import { requestTransfer } from "../../lib/services/stock-ops";
import * as rq from "../../lib/services/rfq";
import "../../lib/services/workflow-handlers";
(async () => {
  const items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  const svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  const sup = Object.fromEntries((await adminQuery("SELECT name_en, id FROM supplier")).map((r) => [r.name_en, r.id]));
  const cust = await id("customer", "first_name = $1", ["Fatima"]);
  const veh = await id("vehicle", "plate_number = $1", ["77120"]);
  const QUS = await id("branch", "code = $1", ["QUS"]);
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-06T10:00", customer_id: cust, vehicle_id: veh, service_asked: "battery and wipers, fleet order", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: items["BAT-70AH"], qty: "8" });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: items["WPR-24"], qty: "30" });
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  const j = await createJobCard(priya, e.id, { odometer_in: "700100" });
  // A quotation still being written, for an enquiry whose complaints suggest two services.
  const e2 = await createEnquiry(priya, { follow_up_at: "2026-12-06T10:00", customer_id: cust, vehicle_id: veh, complaints: "A/C not cooling; Oil change due", source: "walk_in" });
  await addEnquiryLine(priya, e2.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  const q2 = await saveQuotation(priya, e2.id, {});
  const anil = await ctxFor("anil", "YAS"); const yousef = await ctxFor("yousef", "YAS");
  const t1 = await requestTransfer(yousef, { from_branch_id: QUS, note: "bulk test 1", lines: [{ item_id: items["FLT-AIR-17801"], qty: "2" }, { item_id: items["FLT-OIL-90915"], qty: "3" }] });
  const t2 = await requestTransfer(yousef, { from_branch_id: QUS, note: "bulk test 2", lines: [{ item_id: items["FLT-AIR-17801"], qty: "1" }, { item_id: items["FLT-OIL-90915"], qty: "2" }] });
  const r = await rq.createRfq(anil, { needed_by: "2026-12-20", lines: [{ item_id: items["OIL-5W30-L"], qty: "20" }, { item_id: items["FLT-OIL-90915"], qty: "10" }] });
  const g = await rq.getRfq(anil, r.id);
  const L = (g.lines as { id: string; item_id: string }[]);
  const lo = L.find((l) => l.item_id === items["OIL-5W30-L"])!.id, lf = L.find((l) => l.item_id === items["FLT-OIL-90915"])!.id;
  await rq.saveQuote(anil, r.id, { supplier_id: sup["Al Futtaim Lubricants"], lead_days: "2", price: { [lo]: "18.50", [lf]: "14.00" } });
  await rq.saveQuote(anil, r.id, { supplier_id: sup["Bridgestone Middle East"], lead_days: "5", price: { [lo]: "19.75", [lf]: "12.25" } });
  console.log("SEED=" + JSON.stringify({ jobId: j.id, t1: t1.id, t1No: t1.docNo, t2: t2.id, t2No: t2.docNo, rfqId: r.id, quoteId: q2.id, supplier: sup["Al Futtaim Lubricants"] }));
  await closePool();
})().catch((e) => { console.error(e); process.exit(1); });
