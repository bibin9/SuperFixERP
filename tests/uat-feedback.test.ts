// Client UAT feedback (29 Nov 2026): optional last name and ID, ID number limits, VIN rules, one line per
// press of "Add", removing a whole bundle, and the enquiry details on the job card.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { createCustomer, createVehicle } from "../lib/services/customers";
import { addEnquiryLine, removeBundleGroup, removeLine, getJob } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { createJobCard } from "./helpers";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { listBundles, addBundle } from "../lib/services/bundles";
import { cleanIdNumber, cleanVin, vinFromScan } from "../lib/id-rules";
import * as ws from "../lib/services/workshop";
import { alertsFor } from "../lib/services/home";

const rejects = (p: Promise<unknown>, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === "validation" && (!msg || msg.test(e.message)));
let cust: string, veh: string, title: string;

before(async () => {
  await resetTestDb(true);
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
  title = (await adminQuery("SELECT code FROM customer_title WHERE active LIMIT 1"))[0].code;
});
after(async () => { await closePool(); });

test("customer: last name and ID are optional; an ID number is held to its type's length", async () => {
  const priya = await ctxFor("priya", "YAS");
  const base = { customer_type: "individual", title, first_name: "Single", country_code: "AE" };
  const r = await createCustomer(priya, { ...base, mobile: "0501230001" });
  assert.ok(r.id);
  const row = (await adminQuery("SELECT last_name, id_type, id_number FROM customer WHERE id = $1", [r.id]))[0];
  assert.deepEqual([row.last_name, row.id_type, row.id_number], [null, null, null]);
  // Emirates ID: 15 digits only; more is refused, dashes are fine.
  await rejects(createCustomer(priya, { ...base, mobile: "0501230002", id_type: "Emirates ID", id_number: "7841990123456712" }), /15 digits/);
  await rejects(createCustomer(priya, { ...base, mobile: "0501230002", id_type: "Passport", id_number: "N1234567890123" }), /12/);
  await rejects(createCustomer(priya, { ...base, mobile: "0501230002", id_number: "784199012345671" }), /ID type/);
  await rejects(createCustomer(priya, { ...base, mobile: "0501230002", id_type: "Passport" }), /ID number/);
  const ok = await createCustomer(priya, { ...base, mobile: "0501230002", id_type: "Emirates ID", id_number: "784-1990-1234567-1" });
  assert.equal((await adminQuery("SELECT id_number FROM customer WHERE id = $1", [ok.id]))[0].id_number, "784-1990-1234567-1");
  // The form helpers stop typing at the limit.
  assert.equal(cleanIdNumber("Emirates ID", "784-1990-1234567-1999"), "784199012345671");
  assert.equal(cleanIdNumber("Passport", "n12-34 567"), "N1234567");
});

test("VIN: exactly 17; scanned codes give the VIN inside them", async () => {
  const priya = await ctxFor("priya", "YAS");
  const car = { owner_customer_id: cust, registered_in: "AUH", plate_code: "5", make: "Kia", model: "Rio", model_year: "2020" };
  await rejects(createVehicle(priya, { ...car, plate_number: "41001", vin: "JTMHV05J60412345" }), /17/);
  await rejects(createVehicle(priya, { ...car, plate_number: "41001", vin: "JTMHV05J6041234567" }), /17/);
  const v = await createVehicle(priya, { ...car, plate_number: "41001", vin: "jtmhv05j604123456", vin_scanned: "1" });
  assert.ok(v.id);
  const a = (await adminQuery("SELECT changes FROM audit_log WHERE entity = 'vehicle' AND entity_id = $1::text", [v.id]))[0];
  assert.equal(JSON.stringify(a).includes("vin_scanned"), true);
  assert.equal(cleanVin("jtm-hv05 j604123456789"), "JTMHV05J604123456");
  assert.equal(vinFromScan("REG|JTMHV05J604123456|2027-01-01"), "JTMHV05J604123456");
  assert.equal(vinFromScan("12345"), null);
});

test("Add outside work pressed twice with the same form adds one line; a bundle can be removed in one go", async () => {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Brake noise and tyres", source: "walk_in", notes: "Customer waits in the lounge" });
  const key = crypto.randomUUID();
  const f = { line_type: "outside", description: "Tyre balancing at supplier", unit_price: "50", request_key: key };
  const [a, b] = await Promise.all([addEnquiryLine(priya, e.id, f), addEnquiryLine(priya, e.id, f)]);
  assert.equal(a.id, b.id);
  assert.equal((await adminQuery("SELECT count(*)::int n FROM job_line WHERE enquiry_id = $1 AND line_type = 'outside'", [e.id]))[0].n, 1);
  // A new form (new key) adds a second one on purpose.
  await addEnquiryLine(priya, e.id, { ...f, request_key: crypto.randomUUID() });
  assert.equal((await adminQuery("SELECT count(*)::int n FROM job_line WHERE enquiry_id = $1 AND line_type = 'outside'", [e.id]))[0].n, 2);

  const tyres = (await listBundles(priya)).find((x) => x.code === "B-TYR4")!;
  const bk = crypto.randomUUID();
  await addBundle(priya, { kind: "enquiry", id: e.id }, tyres.id, { request_key: bk });
  await addBundle(priya, { kind: "enquiry", id: e.id }, tyres.id, { request_key: bk });
  const lines = await adminQuery("SELECT id, bundle_group, bundle_id FROM job_line WHERE enquiry_id = $1 AND bundle_group IS NOT NULL AND NOT removed", [e.id]);
  assert.equal(lines.length, 3);
  assert.equal(new Set(lines.map((l) => l.bundle_group)).size, 1);
  // One line of the bundle can go on its own, then the rest of the bundle in one go.
  await removeLine(priya, lines[0].id);
  assert.equal((await removeBundleGroup(priya, lines[0].bundle_group)).count, 2);
  assert.equal((await adminQuery("SELECT count(*)::int n FROM job_line WHERE enquiry_id = $1 AND bundle_group IS NOT NULL AND NOT removed", [e.id]))[0].n, 0);
  await assert.rejects(removeBundleGroup(priya, lines[0].bundle_group));

  // The enquiry's request and notes show on the job card.
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "400000" });
  const j = await getJob(priya, job.id);
  assert.equal(j.job.enquiry_asked, "Brake noise and tyres");
  assert.equal(j.job.enquiry_notes, "Customer waits in the lounge");
  assert.equal(j.job.enquiry_source, "walk_in");
  assert.equal(j.job.enquiry_follow_up !== null, true);
  assert.ok(j.job.enquiry_date && j.job.enquiry_advisor);
});

test("Found extra work: the technician's report alerts the advisor and changes nothing else on the job", async () => {
  const priya = await ctxFor("priya", "YAS"), khalid = await ctxFor("khalid", "YAS");
  const ramesh = await ctxFor("ramesh", "YAS"), arjun = await ctxFor("arjun", "YAS");
  const svc = (await adminQuery("SELECT id FROM service WHERE code = 'DIAG'"))[0].id;
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "diag", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc });
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "410000" });
  const line = (await adminQuery("SELECT id FROM job_line WHERE job_card_id = $1", [job.id]))[0].id;
  await ws.setAssignments(khalid, line, [ramesh.userId]);
  await ws.clock(ramesh, line, "clock_in");
  const before = await adminQuery("SELECT status, version FROM job_card WHERE id = $1", [job.id]);
  const lines0 = (await adminQuery("SELECT count(*)::int n FROM job_line WHERE job_card_id = $1", [job.id]))[0].n;

  // Only a technician on the job (or the advisor / foreman) can report; a description is needed.
  await assert.rejects(ws.reportExtraWork(arjun, job.id, { description: "x" }), (x: unknown) => x instanceof AppError && x.code === "forbidden");
  await rejects(ws.reportExtraWork(ramesh, job.id, { description: " " }), /extra work/);
  const rid = await ws.reportExtraWork(ramesh, job.id, { description: "Front brake discs worn", note: "Below 2 mm", line_id: line });

  // Nothing else moves: same status and version, no new line, the technician is still clocked in.
  assert.deepEqual(await adminQuery("SELECT status, version FROM job_card WHERE id = $1", [job.id]), before);
  assert.equal((await adminQuery("SELECT count(*)::int n FROM job_line WHERE job_card_id = $1", [job.id]))[0].n, lines0);
  assert.equal((await ws.myJobs(ramesh)).find((j) => j.line_id === line)?.state, "working");

  // The advisor gets the alert; the technician does not.
  assert.ok((await alertsFor(priya)).some((a) => a.group === "Extra work found" && a.href === `/jobs/${job.id}#extra`));
  assert.ok(!(await alertsFor(ramesh)).some((a) => a.group === "Extra work found"));

  // Closing it is the advisor's: "not needed" needs a reason; once closed the alert goes.
  await assert.rejects(ws.closeExtraWork(ramesh, rid, "quoted"), (x: unknown) => x instanceof AppError && x.code === "forbidden");
  await rejects(ws.closeExtraWork(priya, rid, "dismissed", ""), /why/);
  await ws.closeExtraWork(priya, rid, "quoted");
  await rejects(ws.closeExtraWork(priya, rid, "quoted"), /already/);
  assert.ok(!(await alertsFor(priya)).some((a) => a.group === "Extra work found"));
});

test("removing a line or bundle cancels the open quotation that lists it, so the customer cannot approve removed work", async () => {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "tyres", source: "walk_in" });
  const tyres = (await listBundles(priya)).find((x) => x.code === "B-TYR4")!;
  await addBundle(priya, { kind: "enquiry", id: e.id }, tyres.id);
  const lines = await adminQuery("SELECT id, bundle_group FROM job_line WHERE enquiry_id = $1 AND NOT removed ORDER BY line_no", [e.id]);
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);

  // Removing one bundle item after sending cancels the sent quotation; the customer's answer on it is refused.
  const r = await removeLine(priya, lines[0].id);
  assert.deepEqual(r.cancelled, [qt.docNo]);
  assert.equal((await adminQuery("SELECT status FROM quotation WHERE id = $1", [qt.id]))[0].status, "superseded");
  await assert.rejects(recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null),
    (x: unknown) => x instanceof AppError && x.code === "conflict");
  assert.equal((await adminQuery("SELECT approval_status FROM job_line WHERE id = $1", [lines[0].id]))[0].approval_status, "pending");

  // A new revision has only the lines left; the customer approves it and the job card gets exactly those.
  const q2 = await saveQuotation(priya, e.id, {});
  const ql2 = await adminQuery("SELECT id, job_line_id FROM quotation_line WHERE quotation_id = $1", [q2.id]);
  assert.equal(ql2.length, 2);
  assert.ok(!ql2.some((l) => l.job_line_id === lines[0].id));
  await sendQuotation(priya, q2.id);
  await recordDecisionsByStaff(priya, q2.id, Object.fromEntries(ql2.map((l) => [l.id, "approved"])), "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "420000" });
  assert.equal((await adminQuery("SELECT count(*)::int n FROM job_line WHERE job_card_id = $1 AND NOT removed", [job.id]))[0].n, 2);

  // Removing with no open quotation cancels nothing; removing a whole bundle after saving a quote cancels it too.
  const e2 = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "tyres", source: "walk_in" });
  await addBundle(priya, { kind: "enquiry", id: e2.id }, tyres.id);
  await addEnquiryLine(priya, e2.id, { line_type: "outside", description: "Balancing", unit_price: "40" });
  const l2 = await adminQuery("SELECT id, bundle_group FROM job_line WHERE enquiry_id = $1 AND NOT removed ORDER BY line_no", [e2.id]);
  const out = l2.find((l) => !l.bundle_group)!;
  assert.deepEqual((await removeLine(priya, out.id)).cancelled, []);
  const q3 = await saveQuotation(priya, e2.id, {});
  const rb = await removeBundleGroup(priya, l2[0].bundle_group);
  assert.deepEqual(rb.cancelled, [q3.docNo]);
});
