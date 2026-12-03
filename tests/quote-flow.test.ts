// UAT walkthrough (2 Dec 2026): enquiry → quotation → job card as separate steps, partial approval, convert once,
// a job card that waits for the car, service items that skip the store, lines edited in place, and extra work
// that goes to the customer on its own and then to the technician who found it.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, addJobLine, assignTechnician, changeStatus, saveCheckin } from "../lib/services/jobs";
import { createEnquiry, createJobCard, listEnquiries } from "../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { createQuotation, listQuotations, updateLine, updateLinesFromForm, parsePick, getQuotationView, addComplaintWork, complaintsWithWork, deferConcern, linkLineToConcern } from "../lib/services/quote-flow";
import * as ws from "../lib/services/workshop";
import { storeQueue } from "../lib/services/stock-ops";

const fails = (p: Promise<unknown>, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && (!msg || msg.test(e.message)));
let cust: string, veh: string, service: string, carWash: string;

before(async () => {
  await resetTestDb(true);
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
  service = (await adminQuery("SELECT id FROM service WHERE active ORDER BY name_en LIMIT 1"))[0].id;
  // Car wash set up the right way: a Service item, so it never goes to the store.
  carWash = (await adminQuery(
    "INSERT INTO item (part_no, description, list_price, vat_code, item_type, category) VALUES ('CW-01', 'Car wash', 10, 'SR', 'service', 'service') RETURNING id"))[0].id;
});
after(async () => { await closePool(); });

async function enquiry(asked = "Shock absorber noise") {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, service_asked: asked, source: "walk_in", complaints: "Noise from front left" });
  // These tests build the lines themselves: no "To check and price" line for the free-text complaint.
  await adminQuery("UPDATE enquiry SET complaints = NULL WHERE id = $1", [e.id]);
  return { priya, e };
}
const qLines = (qid: string) => adminQuery("SELECT id, description, job_line_id FROM quotation_line WHERE quotation_id = $1 ORDER BY line_no", [qid]);

test("Create quotation ends the enquiry; the first save fills that draft and keeps its number", async () => {
  const { priya, e } = await enquiry();
  const q = await createQuotation(priya, e.id);
  assert.equal((await adminQuery("SELECT status FROM enquiry WHERE id = $1", [e.id]))[0].status, "quoted");
  const again = await createQuotation(priya, e.id);
  assert.equal(again.id, q.id);
  assert.equal(again.existing, true);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service, for_request: "Shock absorber noise" });
  const saved = await saveQuotation(priya, e.id, {});
  assert.equal(saved.id, q.id);
  assert.equal(saved.docNo, q.docNo);
  assert.equal((await adminQuery("SELECT count(*)::int n FROM quotation WHERE enquiry_id = $1", [e.id]))[0].n, 1);
  const view = await getQuotationView(priya, q.id);
  assert.equal(view.lines[0].for_request, "Shock absorber noise");
  // The list shows it; the enquiry row carries the quotation number.
  const rows = await listQuotations(priya, "", q.docNo);
  assert.equal(rows[0].id, q.id);
  assert.equal(rows[0].next, "Send to customer");
  const enqRow = (await listEnquiries(priya, "", e.docNo))[0];
  assert.equal(enqRow.quote_no, q.docNo);
});

test("partial approval: service approved, car wash declined; only the service goes to the job card, once", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: carWash });
  const q = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, q.id);
  const ls = await qLines(q.id);
  const wash = ls.find((l) => l.description.includes("Car wash"))!;
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l) => [l.id, l.id === wash.id ? "declined" : "approved"])), "in_person", null);
  const qq = (await adminQuery("SELECT status, grand_total, approved_total FROM quotation WHERE id = $1", [q.id]))[0];
  assert.equal(qq.status, "partly_approved");
  assert.ok(Number(qq.approved_total) < Number(qq.grand_total));
  // The answer made the job card itself (UAT, 2 Dec); no odometer needed, the job card waits for the car.
  const made = (await adminQuery("SELECT id, checked_in_at FROM job_card WHERE enquiry_id = $1", [e.id]))[0];
  assert.ok(made, "approval creates the job card");
  assert.equal(made.checked_in_at, null, "it is a draft until the car is checked in");
  const job = await createJobCard(priya, e.id, { job_type: "service" });
  assert.equal(job.id, made.id);
  const onJob = await adminQuery("SELECT description, approval_status FROM job_line WHERE job_card_id = $1", [job.id]);
  assert.equal(onJob.length, 1);
  assert.equal(onJob[0].approval_status, "approved");
  assert.equal((await adminQuery("SELECT count(*)::int n FROM stock_commitment WHERE job_line_id = $1", [wash.job_line_id]))[0].n, 0);
  // Pressing Create job card again opens the same one.
  const again = await createJobCard(priya, e.id, {});
  assert.equal(again.id, job.id);
  assert.equal(again.existing, true);
  assert.equal((await listQuotations(priya, "", q.docNo))[0].shown, "job_card_created");
});

test("a car wash set up as a service item is never reserved, back-ordered or issued", async () => {
  const { priya, e } = await enquiry("Wash");
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: carWash });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await qLines(q.id);
  await recordDecisionsByStaff(priya, q.id, { [ls[0].id]: "approved" }, "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "120000" });
  assert.equal(job.backOrdered, false);
  assert.equal((await adminQuery("SELECT status FROM job_card WHERE id = $1", [job.id]))[0].status, "approved");
  assert.equal((await adminQuery("SELECT count(*)::int n FROM stock_commitment WHERE job_line_id = $1", [ls[0].job_line_id]))[0].n, 0);
  const anil = await ctxFor("anil", "YAS");
  const queue = await storeQueue(anil);
  assert.equal(queue.toIssue.some((r) => r.job_line_id === ls[0].job_line_id), false);
});

test("work starts only after check-in: no clock-in or Start work before the odometer and check-in are saved", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await qLines(q.id);
  await recordDecisionsByStaff(priya, q.id, { [ls[0].id]: "approved" }, "in_person", null);
  const job = await createJobCard(priya, e.id, {});
  const tech = await id("app_user", "username = $1", ["ramesh"]);
  await assignTechnician(priya, ls[0].job_line_id, tech);
  const ramesh = await ctxFor("ramesh", "YAS");
  await fails(ws.clock(ramesh, ls[0].job_line_id, "clock_in"), /not checked in/);
  const v = (await adminQuery("SELECT version FROM job_card WHERE id = $1", [job.id]))[0].version;
  await fails(changeStatus(priya, job.id, "in_progress", { version: String(v) }), /Check the car in/);
  await fails(saveCheckin(priya, job.id, {}), /odometer/);
  await saveCheckin(priya, job.id, { odometer_in: "130000", fuel_level: "4" });
  const j = (await adminQuery("SELECT odometer_in, checked_in_at FROM job_card WHERE id = $1", [job.id]))[0];
  assert.equal(j.odometer_in, 130000);
  assert.ok(j.checked_in_at);
  await ws.clock(ramesh, ls[0].job_line_id, "clock_in");
  await ws.clock(ramesh, ls[0].job_line_id, "clock_out");
});

test("a line not answered yet is changed in place; an answered one is not; the open quotation is withdrawn", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  const l = await addEnquiryLine(priya, e.id, parsePick({ pick: "outside", description: "Alignment at supplier", unit_price: "80" }));
  const q = await saveQuotation(priya, e.id, {});
  const r = await updateLine(priya, l.id, { qty: "2", for_request: "Pulls to the left" });
  assert.deepEqual(r.cancelled, [q.docNo]);
  const row = (await adminQuery("SELECT qty, for_request FROM job_line WHERE id = $1", [l.id]))[0];
  assert.equal(Number(row.qty), 2);
  assert.equal(row.for_request, "Pulls to the left");
  const q2 = await saveQuotation(priya, e.id, {});
  const ls = await qLines(q2.id);
  await recordDecisionsByStaff(priya, q2.id, { [ls[0].id]: "approved" }, "in_person", null);
  await fails(updateLine(priya, l.id, { qty: "3" }), /answered/);
  assert.throws(() => parsePick({ pick: "" }), /Choose the work or part/);
  assert.throws(() => parsePick({ pick: "outside" }), /Describe/);
  assert.deepEqual(parsePick({ pick: `svc:${service}` }), { line_type: "labour", service_id: service });
});

test("one Save quotation saves the lines edited in the table; an unchanged line is left alone, a bad one names its line", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  const a = await addEnquiryLine(priya, e.id, parsePick({ pick: "outside", description: "Alignment at supplier", unit_price: "80" }));
  const b = await addEnquiryLine(priya, e.id, parsePick({ pick: "outside", description: "Wheel balancing", unit_price: "40" }));
  const before = (await adminQuery("SELECT version FROM job_line WHERE id = $1", [b.id]))[0].version;
  await updateLinesFromForm(priya, { [`ln.${a.id}.qty`]: "3", [`ln.${a.id}.description`]: "Alignment (4 wheels)", [`ln.${b.id}.qty`]: "1", [`ln.${b.id}.unit_price`]: "40.00", doc_discount: "" });
  const rows = await adminQuery("SELECT id, qty, description, version FROM job_line WHERE id = ANY($1)", [[a.id, b.id]]);
  const ra = rows.find((r) => r.id === a.id)!; const rb = rows.find((r) => r.id === b.id)!;
  assert.equal(Number(ra.qty), 3);
  assert.equal(ra.description, "Alignment (4 wheels)");
  assert.equal(rb.version, before);
  const q = await saveQuotation(priya, e.id, {});
  assert.ok(q.docNo);
  await assert.rejects(updateLinesFromForm(priya, { [`ln.${b.id}.qty`]: "-1" }), /^Error: Line \d+: Quantity/);
});

test("extra work: only the extra item goes to the customer, and once approved it is the finder's job", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await qLines(q.id);
  await recordDecisionsByStaff(priya, q.id, { [ls[0].id]: "approved" }, "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "140000" });
  await saveCheckin(priya, job.id, {});
  const tech = await id("app_user", "username = $1", ["ramesh"]);
  await assignTechnician(priya, ls[0].job_line_id, tech);
  const ramesh = await ctxFor("ramesh", "YAS");
  await ws.clock(ramesh, ls[0].job_line_id, "clock_in");
  const reportId = await ws.reportExtraWork(ramesh, job.id, { description: "Front brake pads worn", line_id: ls[0].job_line_id });
  assert.equal((await ws.myExtraReports(ramesh)).find((x) => x.id === reportId)!.stage, "with_advisor");

  // Send to customer: the work is added for the report and the revised quotation is saved.
  const svc2 = (await adminQuery("SELECT id FROM service WHERE active AND id <> $1 ORDER BY name_en LIMIT 1", [service]))[0].id;
  await addJobLine(priya, job.id, parsePick({ pick: `svc:${svc2}`, report_id: reportId }));
  const rq = await saveQuotation(priya, e.id, {});
  const sent = await sendQuotation(priya, rq.id);
  const extraLine = (await adminQuery("SELECT quoted_line_id FROM extra_work_report WHERE id = $1", [reportId]))[0].quoted_line_id;
  const extra = (await adminQuery("SELECT description, line_total FROM quotation_line WHERE quotation_id = $1 AND job_line_id = $2", [rq.id, extraLine]))[0];
  assert.equal(sent.pendingItems, extra.description);
  assert.equal(sent.pendingTotal, Number(extra.line_total).toFixed(2));
  assert.equal((await ws.myExtraReports(ramesh)).find((x) => x.id === reportId)!.stage, "waiting_customer");

  const rls = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1 AND decision = 'pending'", [rq.id]);
  await recordDecisionsByStaff(priya, rq.id, Object.fromEntries(rls.map((x) => [x.id, "approved"])), "phone", "Customer said yes on the phone");
  assert.equal((await adminQuery("SELECT technician_id FROM job_line WHERE id = $1", [extraLine]))[0].technician_id, tech);
  assert.equal((await ws.myExtraReports(ramesh)).find((x) => x.id === reportId)!.stage, "approved");
  assert.ok((await ws.myJobs(ramesh)).some((j) => j.line_id === extraLine && j.extra_work));
});

test("the technician clocks the whole job card in one tap; approved extra work notifies the technician and the branch user, and resumes at once", async () => {
  const { alertsFor } = await import("../lib/services/home");
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  const svcs = (await adminQuery("SELECT id FROM service WHERE active ORDER BY name_en LIMIT 3")).map((r) => r.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svcs[0] });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svcs[1] });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await qLines(q.id);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l) => [l.id, "approved"])), "in_person", null);
  const job = (await adminQuery("SELECT converted_job_id id FROM enquiry WHERE id = $1", [e.id]))[0];
  await saveCheckin(priya, job.id, { odometer_in: "160000" });
  const tech = await id("app_user", "username = $1", ["ramesh"]);
  for (const l of ls) await assignTechnician(priya, l.job_line_id, tech);
  const ramesh = await ctxFor("ramesh", "YAS");
  const mine = async () => (await ws.myJobs(ramesh)).filter((j) => j.job_id === job.id);

  // One tap: every line of this job starts (after confirming the switch from the earlier test's job); a second tap is refused.
  await fails(ws.clockJob(ramesh, job.id, "clock_in"), /Switch to this job/);
  assert.equal((await ws.clockJob(ramesh, job.id, "clock_in", { confirmSwitch: true })).lines, 2);
  assert.ok((await mine()).every((j) => j.state === "working"));
  assert.equal((await adminQuery("SELECT status FROM job_card WHERE id = $1", [job.id]))[0].status, "in_progress");
  await fails(ws.clockJob(ramesh, job.id, "clock_in"), /already clocked in/);
  await fails(ws.clockJob(ramesh, job.id, "pause"), /pause reason/i);
  assert.equal((await ws.clockJob(ramesh, job.id, "pause", { reason: "parts" })).lines, 2);
  assert.ok((await mine()).every((j) => j.state === "paused"));

  // Found extra work goes against the job card, not a line; the customer approves it.
  const reportId = await ws.reportExtraWork(ramesh, job.id, { description: "Wiper blades split" });
  await addJobLine(priya, job.id, parsePick({ pick: `svc:${svcs[2]}`, report_id: reportId }));
  const rq = await saveQuotation(priya, e.id, {});
  const rls = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1 AND decision = 'pending'", [rq.id]);
  await recordDecisionsByStaff(priya, rq.id, Object.fromEntries(rls.map((x) => [x.id, "approved"])), "phone", "Yes on the phone");
  const extraLine = (await adminQuery("SELECT quoted_line_id FROM extra_work_report WHERE id = $1", [reportId]))[0].quoted_line_id;

  // Both are told, on the bell.
  const docNo = (await adminQuery("SELECT doc_no FROM job_card WHERE id = $1", [job.id]))[0].doc_no;
  const techAlert = (await alertsFor(ramesh)).find((a) => a.group === "Customer approved extra work" && a.text.startsWith(docNo));
  assert.equal(techAlert?.href, "/my-jobs");
  const branchAlert = (await alertsFor(priya)).find((a) => a.group === "Customer approved extra work" && a.href === `/jobs/${job.id}#workshop`);
  assert.match(branchAlert!.sub!, /Ramesh/i);

  // One tap resumes the paused work and starts the new work.
  assert.equal((await ws.clockJob(ramesh, job.id, "clock_in")).lines, 3);
  const after = await mine();
  assert.equal(after.length, 3);
  assert.ok(after.every((j) => j.state === "working"));
  assert.ok(after.some((j) => j.line_id === extraLine && j.extra_work));
  assert.ok(!(await alertsFor(ramesh)).some((a) => a.group === "Customer approved extra work" && a.href === "/my-jobs" && a.text.startsWith(docNo)));
  assert.ok(!(await alertsFor(priya)).some((a) => a.group === "Customer approved extra work" && a.href === `/jobs/${job.id}#workshop`));

  // Work finished for the whole job in one tap; the job can go to the quality check.
  assert.equal((await ws.clockJob(ramesh, job.id, "clock_out")).lines, 3);
  assert.ok((await ws.boardWorkState(ramesh, job.id)).allDone);
  await changeStatus(priya, job.id, "quality_check");
  await fails(ws.clockJob(ramesh, job.id, "clock_in"), /clocking is closed/);

  // Time is counted once for the job, not once per line: put the clock events at known times.
  await adminQuery("DELETE FROM time_event WHERE job_card_id = $1 AND kind IN ('pause','resume')", [job.id]);
  await adminQuery(`UPDATE time_event SET at = CASE WHEN kind = 'clock_in' THEN timestamptz '2026-12-03 08:00+04' ELSE timestamptz '2026-12-03 09:00+04' END
                     WHERE job_card_id = $1`, [job.id]);
  const w = await ws.jobWorkshop(priya, job.id);
  assert.equal(w.totalMinutes, 60, "one hour on the job, not three");
  assert.deepEqual(w.byTech.map((t) => t.minutes), [60]);
  const sqlH = (await adminQuery(`SELECT ${ws.workedHoursSql("e.job_card_id = $1")} h`, [job.id]))[0].h;
  assert.equal(Number(sqlH), 1);
  const { runReport } = await import("../lib/services/reports");
  const anil = await ctxFor("admin", "YAS");
  const avg = await runReport(anil, "work_avg_time", { from: "2026-12-01", to: "2026-12-31" });
  const ours = (await adminQuery("SELECT coalesce(s.name_en, l.description) w, l.standard_hours FROM job_line l LEFT JOIN service s ON s.id = l.service_id WHERE l.job_card_id = $1 AND NOT l.removed AND l.line_type = 'labour'", [job.id]));
  assert.ok(ours.every((o) => avg.rows.some((r) => r.work === o.w)), "each work type of the job is in the report");
});

test("extra work the advisor adds without a report goes, once approved, to the technician already on the job", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await qLines(q.id);
  await recordDecisionsByStaff(priya, q.id, { [ls[0].id]: "approved" }, "in_person", null);
  const job = (await adminQuery("SELECT converted_job_id id FROM enquiry WHERE id = $1", [e.id]))[0];
  await saveCheckin(priya, job.id, { odometer_in: "170000" });
  const tech = await id("app_user", "username = $1", ["ramesh"]);
  await assignTechnician(priya, ls[0].job_line_id, tech);
  const svc2 = (await adminQuery("SELECT id FROM service WHERE active AND id <> $1 ORDER BY name_en LIMIT 1", [service]))[0].id;
  const extra = await addJobLine(priya, job.id, parsePick({ pick: `svc:${svc2}` }));
  const rq = await saveQuotation(priya, e.id, {});
  const rls = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1 AND decision = 'pending'", [rq.id]);
  await recordDecisionsByStaff(priya, rq.id, Object.fromEntries(rls.map((x) => [x.id, "approved"])), "phone", "Yes on the phone");
  assert.equal((await adminQuery("SELECT technician_id FROM job_line WHERE id = $1", [extra.id]))[0].technician_id, tech);
});

test("a complaint fills in its standard work: the service and parts set up for it, each line for that complaint; the approval makes the job card", async () => {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Service", source: "walk_in", complaints: "Oil change due" });
  // The complaint written on the enquiry is matched: the quotation opens with its work already on it.
  const q = await createQuotation(priya, e.id);
  const lines = await adminQuery("SELECT line_type, for_request, qty FROM job_line WHERE enquiry_id = $1 AND NOT removed ORDER BY line_no", [e.id]);
  assert.equal(lines.filter((l) => l.line_type === "labour").length, 1);
  assert.equal(lines.filter((l) => l.line_type === "part").length, 2, "oil filter and engine oil");
  assert.ok(lines.every((l) => l.for_request === "Oil change due"));
  // Another complaint picked on the quotation screen adds its work; picking it again adds nothing twice.
  const brakes = (await complaintsWithWork(priya)).find((c) => c.name_en.startsWith("Squeaking"))!;
  assert.ok(await addComplaintWork(priya, e.id, brakes.id) > 0);
  assert.equal(await addComplaintWork(priya, e.id, brakes.id), 0);
  // Quantity stays editable in place.
  const pad = (await adminQuery("SELECT l.id FROM job_line l JOIN item i ON i.id = l.item_id WHERE l.enquiry_id = $1 AND i.part_no = 'BRK-PAD-FR-LC'", [e.id]))[0];
  await updateLine(priya, pad.id, { qty: "2" });
  assert.equal(Number((await adminQuery("SELECT qty FROM job_line WHERE id = $1", [pad.id]))[0].qty), 2);
  // Customer approves: the job card is made at once with every approved line, and nothing is typed again.
  const saved = await saveQuotation(priya, e.id, {});
  assert.equal(saved.id, q.id);
  await sendQuotation(priya, q.id);
  const ls = await qLines(q.id);
  const r = await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l) => [l.id, "approved"])), "phone", "Approved on the phone");
  assert.ok(r.jobCreated, "the job card is created by the approval");
  const job = (await adminQuery("SELECT id, complaints, checked_in_at FROM job_card WHERE id = $1", [r.jobCreated!.id]))[0];
  assert.equal(job.complaints, "Oil change due");
  assert.equal(job.checked_in_at, null);
  assert.equal((await adminQuery("SELECT count(*)::int n FROM job_line WHERE job_card_id = $1 AND NOT removed", [job.id]))[0].n, ls.length);
});

test("an enquiry needs the customer's complaints, not a separate 'service asked about'; its title is taken from them", async () => {
  const priya = await ctxFor("priya", "YAS");
  await fails(createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, source: "walk_in" }), /complaint/);
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, source: "walk_in", complaints: "Oil change due. Car pulling to one side. Bad smell from the A/C" });
  const row = (await adminQuery("SELECT service_asked FROM enquiry WHERE id = $1", [e.id]))[0];
  assert.equal(row.service_asked, "Oil change due, Car pulling to one side +1 more");
});

test("a concern without standard work gets no line by itself (never outside work); the quotation lists it as having no work yet", async () => {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, source: "walk_in",
    complaints: "Squeaking or grinding noise when braking. Bad smell from the A/C. Door handle loose" });
  const q = await createQuotation(priya, e.id);
  const lines = await adminQuery("SELECT id, line_type, description, for_request, unit_price FROM job_line WHERE enquiry_id = $1 AND NOT removed ORDER BY line_no", [e.id]);
  const forReq = new Set(lines.map((l) => l.for_request));
  for (const c of ["Squeaking or grinding noise when braking", "Bad smell from the A/C"]) assert.ok(forReq.has(c), c);
  assert.ok(!forReq.has("Door handle loose"));
  assert.ok(!lines.some((l) => l.line_type === "outside"));
  assert.ok(q.id);
});

test("a concern put off to a later visit keeps its wording, gets no work, and one with work cannot be put off", async () => {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, source: "walk_in",
    complaints: "Squeaking or grinding noise when braking. Door handle loose" });
  await createQuotation(priya, e.id);
  await fails(deferConcern(priya, e.id, "Squeaking or grinding noise when braking", true), /already has work/);
  await fails(deferConcern(priya, e.id, "Not on this enquiry", true), /not on this enquiry/);
  assert.equal(await deferConcern(priya, e.id, "door handle loose", true), "Door handle loose");
  let row = (await adminQuery("SELECT complaints, deferred_concerns FROM enquiry WHERE id = $1", [e.id]))[0];
  assert.deepEqual(row.deferred_concerns, ["Door handle loose"]);
  assert.match(row.complaints, /Door handle loose/);
  assert.equal((await adminQuery("SELECT count(*)::int n FROM job_line WHERE enquiry_id = $1 AND for_request = 'Door handle loose'", [e.id]))[0].n, 0);
  await deferConcern(priya, e.id, "Door handle loose", false);
  row = (await adminQuery("SELECT deferred_concerns FROM enquiry WHERE id = $1", [e.id]))[0];
  assert.deepEqual(row.deferred_concerns, []);
});

test("an older line with no concern can be linked to it later; the saved and sent quotation stays as it is (third UAT report)", async () => {
  const { priya, e } = await enquiry();
  await adminQuery("UPDATE enquiry SET complaints = 'Brake noise. Wiper streaks' WHERE id = $1", [e.id]);
  const l = await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  await adminQuery("UPDATE job_line SET for_request = NULL WHERE id = $1", [l.id]); // as on an older record
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  await fails(linkLineToConcern(priya, e.id, l.id, "Not on this enquiry"), /not on this enquiry/);
  assert.equal(await linkLineToConcern(priya, e.id, l.id, "brake noise"), "Brake noise");
  assert.equal((await adminQuery("SELECT for_request FROM job_line WHERE id = $1", [l.id]))[0].for_request, "Brake noise");
  // Only what the line is for changed: the sent quotation is not withdrawn and no new revision is made.
  assert.equal((await adminQuery("SELECT status FROM quotation WHERE id = $1", [qt.id]))[0].status, "sent");
  assert.equal((await adminQuery("SELECT count(*)::int n FROM quotation WHERE enquiry_id = $1", [e.id]))[0].n, 1);
  // The other concern is put off; once answered, the line cannot be relinked.
  await deferConcern(priya, e.id, "Wiper streaks", true);
  const ql = await qLines(qt.id);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((x) => [x.id, "approved"])), "in_person", null);
  await fails(linkLineToConcern(priya, e.id, l.id, "Wiper streaks"), /answered/);
});

test("removing a line numbers the rest 1, 2, 3; a purchase order needs no approval and its lines renumber too", async () => {
  const { removeLine } = await import("../lib/services/jobs");
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  const svcs = (await adminQuery("SELECT id FROM service WHERE active ORDER BY name_en LIMIT 3")).map((r) => r.id);
  for (const s of svcs) await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: s });
  const live = async () => (await adminQuery("SELECT id, line_no FROM job_line WHERE enquiry_id = $1 AND NOT removed ORDER BY line_no", [e.id]));
  const before = await live();
  await removeLine(priya, before[0].id);
  assert.deepEqual((await live()).map((l) => l.line_no), [1, 2]);
  assert.equal((await live())[0].id, before[1].id);
  const hist = await adminQuery("SELECT changes FROM audit_log WHERE entity = 'job_line' AND entity_id = $1 AND action = 'remove'", [before[0].id]);
  assert.equal(hist[0].changes.line_no, 1, "the history keeps which line was removed");
  // UAT line check, 3 Dec: a line added after a removal is numbered right after the last live line (3, not 4).
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svcs[0] });
  assert.deepEqual((await live()).map((l) => l.line_no), [1, 2, 3]);

  const pu = await import("../lib/services/purchasing");
  const anil = await ctxFor("anil", "YAS");
  const sup = (await adminQuery("SELECT id FROM supplier WHERE active LIMIT 1"))[0].id;
  const items = (await adminQuery("SELECT id FROM item WHERE active AND item_type <> 'service' ORDER BY part_no LIMIT 3")).map((r) => r.id);
  const po = await pu.createPo(anil, { supplier_id: sup });
  for (const it of items) await pu.addPoLine(anil, po.id, { item_id: it, qty: "40", unit_price: "500" });
  const pl = await adminQuery("SELECT id FROM po_line WHERE po_id = $1 ORDER BY line_no", [po.id]);
  await pu.removePoLine(anil, pl[0].id);
  assert.deepEqual((await adminQuery("SELECT line_no FROM po_line WHERE po_id = $1 ORDER BY line_no", [po.id])).map((r) => r.line_no), [1, 2]);
  // AED 40,000+ and still no approval: Save order makes it ready to receive.
  assert.equal(await pu.submitPo(anil, po.id), "approved");
  assert.equal((await adminQuery("SELECT status FROM purchase_order WHERE id = $1", [po.id]))[0].status, "approved");
  // Changing it afterwards keeps it ready.
  const l2 = (await adminQuery("SELECT id FROM po_line WHERE po_id = $1 ORDER BY line_no LIMIT 1", [po.id]))[0].id;
  await pu.updatePoLines(anil, po.id, { [`ln.${l2}.qty`]: "41" });
  assert.equal((await adminQuery("SELECT status FROM purchase_order WHERE id = $1", [po.id]))[0].status, "approved");
});

test("UAT, 3 Dec: every unsent line, the enquiry's own too, can have its description and its work or part changed", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  const svcs = (await adminQuery("SELECT id, name_en, labour_rate, standard_hours FROM service WHERE active ORDER BY name_en LIMIT 2"));
  const part = (await adminQuery("SELECT id, part_no, description, list_price FROM item WHERE active AND item_type <> 'service' ORDER BY part_no LIMIT 1"))[0];
  const a = await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svcs[0].id, for_request: "Noise" });
  const get = async () => (await adminQuery("SELECT * FROM job_line WHERE id = $1", [a.id]))[0];
  // A labour line's description is changed in place.
  await updateLinesFromForm(priya, { [`ln.${a.id}.description`]: "Front brake noise check" });
  assert.equal((await get()).description, "Front brake noise check");
  // Switched to another service: its name, rate, hours come from the master; the concern link stays.
  await updateLinesFromForm(priya, { [`ln.${a.id}.pick`]: `svc:${svcs[1].id}`, [`ln.${a.id}.description`]: "Front brake noise check", [`ln.${a.id}.qty`]: "1" });
  let l = await get();
  assert.equal(l.service_id, svcs[1].id);
  assert.equal(l.description, svcs[1].name_en);
  assert.equal(Number(l.unit_price), Number(svcs[1].labour_rate));
  assert.equal(l.for_request, "Noise");
  // Switched to a part, with a typed description: the part is set, the typed text kept.
  await updateLinesFromForm(priya, { [`ln.${a.id}.pick`]: `item:${part.id}`, [`ln.${a.id}.description`]: "Brake pads (front)" });
  l = await get();
  assert.equal(l.line_type, "part"); assert.equal(l.item_id, part.id); assert.equal(l.service_id, null);
  assert.equal(l.description, "Brake pads (front)");
  assert.equal(Number(l.unit_price), Number(part.list_price));
  // A new line is not linked to a concern unless one is picked.
  const b = await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svcs[0].id });
  assert.equal((await adminQuery("SELECT for_request FROM job_line WHERE id = $1", [b.id]))[0].for_request, null);
});

test("UAT, 3 Dec: a discount on the invoice total is shared over the billed lines in proportion", async () => {
  const { spreadDiscount } = await import("../lib/services/billing-quick");
  const out = spreadDiscount([
    { id: "a", qty: "2", price: "100", disc: "0" },   // 200
    { id: "b", qty: "1", price: "110", disc: "10" },  // 100
    { id: "c", qty: "1", price: "0", disc: "0" },     // nothing to discount
  ], "30");
  assert.deepEqual(out, { a: "20.00", b: "20.00" });
  const odd = spreadDiscount([{ id: "a", qty: "1", price: "10", disc: "" }, { id: "b", qty: "1", price: "10", disc: "" }, { id: "c", qty: "1", price: "10", disc: "" }], "10");
  assert.equal(Object.values(odd).reduce((s, v) => s + Number(v), 0).toFixed(2), "10.00");
  assert.deepEqual(spreadDiscount([{ id: "a", qty: "1", price: "10", disc: "0" }], "0"), {});
  await fails(Promise.resolve().then(() => spreadDiscount([{ id: "a", qty: "1", price: "10", disc: "0" }], "11")), /more than/);
});

test("UAT, 3 Dec: the quantity typed on a new line is kept, and other lines' typed changes are saved with it", async () => {
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  const svc = (await adminQuery("SELECT id, standard_hours FROM service WHERE active AND standard_hours <> 3 ORDER BY name_en LIMIT 1"))[0];
  const a = await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc.id });
  assert.equal(Number((await adminQuery("SELECT qty FROM job_line WHERE id = $1", [a.id]))[0].qty), Number(svc.standard_hours));
  const b = await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc.id, qty: "3" });
  assert.equal(Number((await adminQuery("SELECT qty FROM job_line WHERE id = $1", [b.id]))[0].qty), 3);
  await updateLinesFromForm(priya, { [`ln.${a.id}.qty`]: "4", [`ln.${b.id}.qty`]: "3" });
  assert.equal(Number((await adminQuery("SELECT qty FROM job_line WHERE id = $1", [a.id]))[0].qty), 4);
});

test("UAT, 3 Dec: a job card numbers its lines 1, 2 when quotation line 2 was declined, and again after a removal", async () => {
  const { removeLine } = await import("../lib/services/jobs");
  const { priya, e } = await enquiry();
  await createQuotation(priya, e.id);
  const svcs = (await adminQuery("SELECT id FROM service WHERE active ORDER BY name_en LIMIT 3")).map((r) => r.id);
  for (const s of svcs) await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: s });
  const q = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, q.id);
  const ls = await qLines(q.id);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l, i) => [l.id, i === 1 ? "declined" : "approved"])), "in_person", null);
  const job = (await adminQuery("SELECT id FROM job_card WHERE enquiry_id = $1", [e.id]))[0];
  const nos = async () => (await adminQuery("SELECT line_no FROM job_line WHERE job_card_id = $1 AND NOT removed ORDER BY line_no", [job.id])).map((r) => r.line_no);
  assert.deepEqual(await nos(), [1, 2]);
  const a = await addJobLine(priya, job.id, { line_type: "labour", service_id: svcs[1] });
  assert.deepEqual(await nos(), [1, 2, 3]);
  const b = await addJobLine(priya, job.id, { line_type: "labour", service_id: svcs[2] });
  await removeLine(priya, a.id);
  assert.deepEqual(await nos(), [1, 2, 3]);
  assert.equal((await adminQuery("SELECT line_no FROM job_line WHERE id = $1", [b.id]))[0].line_no, 3);
});
