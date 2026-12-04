// UAT, 2 Dec 2026: parts first, technician second. A part that is not in stock is found from the job card:
// another branch's stock (transfer request), or a purchase order; above the head-office limit (AED 2,500 by default)
// the order goes to Procurement for approval, at or below it the branch orders itself.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId, createJobCard } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { saveQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { createQuotation } from "../lib/services/quote-flow";
import { setAssignments } from "../lib/services/workshop";
import { issueToJobLine } from "../lib/services/stock";
import { jobSourcing, requestPartFromBranch, orderPartForLine } from "../lib/services/part-sourcing";

const fails = (p: Promise<unknown>, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && (!msg || msg.test(e.message)));
let cust: string, veh: string, service: string, yas: string, qus: string, supplier: string, ramesh: string;

before(async () => {
  await resetTestDb(true);
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
  service = (await adminQuery("SELECT id FROM service WHERE active ORDER BY name_en LIMIT 1"))[0].id;
  yas = await branchId("YAS"); qus = await branchId("QUS");
  supplier = (await adminQuery("SELECT id FROM supplier WHERE active ORDER BY name_en LIMIT 1"))[0].id;
  ramesh = await id("app_user", "username = $1", ["ramesh"]);
});
after(async () => { await closePool(); });

/** A part with the given free stock per branch, quoted with one labour line, approved, job card made (car checked in). */
async function jobWithPart(partNo: string, stock: Record<string, number>, price = 100) {
  const item = (await adminQuery(
    "INSERT INTO item (part_no, description, list_price, vat_code, item_type, category, preferred_supplier_id) VALUES ($1, $2, $3, 'SR', 'stock', 'parts', $4) RETURNING id",
    [partNo, `Shock absorber ${partNo}`, price * 2, supplier]))[0].id;
  for (const [b, q] of Object.entries(stock)) {
    await adminQuery("INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) VALUES ($1, $2, $3, $4)", [item, b, q, price]);
  }
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-05T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Noise", source: "walk_in" });
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: item, qty: "1" });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [q.id]);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l) => [l.id, "approved"])), "in_person", null);
  const job = await createJobCard(priya, e.id, { odometer_in: "200000" });
  const lines = await adminQuery("SELECT id, line_type FROM job_line WHERE job_card_id = $1 AND NOT removed", [job.id]);
  return { job, item, labour: lines.find((l) => l.line_type === "labour")!.id as string, part: lines.find((l) => l.line_type === "part")!.id as string };
}

test("parts first: no technician is assigned until the approved parts are issued", async () => {
  const { labour, part } = await jobWithPart("SRC-IN", { [yas]: 4 });
  const yousef = await ctxFor("yousef", "YAS");
  await fails(setAssignments(yousef, labour, [ramesh]), /Issue the parts first/);
  const anil = await ctxFor("anil", "YAS");
  await issueToJobLine(anil, part, "1");
  await setAssignments(yousef, labour, [ramesh]);
  assert.equal((await adminQuery("SELECT technician_id FROM job_line WHERE id = $1", [labour]))[0].technician_id, ramesh);
});

test("out of stock here, free at another branch: the job card shows it and asks that branch for a transfer", async () => {
  const { job, labour, part } = await jobWithPart("SRC-TR", { [qus]: 3 });
  const yousef = await ctxFor("yousef", "YAS");
  const s = await jobSourcing(yousef, job.id);
  const l = s.lines[part];
  assert.ok(l, "the part line is listed as short");
  assert.equal(l.short, "1");
  assert.equal(l.status, null);
  assert.deepEqual(l.elsewhere.map((b) => b.code), ["QUS"]);
  const t = await requestPartFromBranch(yousef, part, qus);
  assert.match(t.docNo, /./);
  const after = (await jobSourcing(yousef, job.id)).lines[part];
  assert.equal(after.sourceType, "transfer");
  assert.match(after.status!, /Transfer/);
  // Asking twice is refused; the technician still waits for the part.
  await fails(requestPartFromBranch(yousef, part, qus), /Already being sourced/);
  await fails(setAssignments(yousef, labour, [ramesh]), /Issue the parts first/);
});

test("no branch has it: a small order is placed by the branch, a large one goes to head office first", async () => {
  // Purchase orders need no approval by default (UAT, 3 Dec); this test covers the approval workflow, so it is switched on.
  await adminQuery("DELETE FROM setting WHERE key = 'purchasing.po_approval'");
  await adminQuery("INSERT INTO setting (key, value, grp, description) VALUES ('purchasing.po_approval', '\"on\"', 'Purchasing', 'Purchase orders need approval')");
  const yousef = await ctxFor("yousef", "YAS");
  const small = await jobWithPart("SRC-PO1", {});
  assert.deepEqual((await jobSourcing(yousef, small.job.id)).lines[small.part].elsewhere, []);
  const po1 = await orderPartForLine(yousef, small.part, { supplier_id: supplier, unit_price: "200" });
  assert.equal(po1.status, "approved");
  assert.equal(po1.headOffice, false);
  assert.equal((await adminQuery("SELECT job_line_id FROM po_line WHERE po_id = $1", [po1.id]))[0].job_line_id, small.part);
  assert.match((await jobSourcing(yousef, small.job.id)).lines[small.part].status!, /placed with/);
  // UAT, 4 Dec: the job card's popup has the order and its line, and the part is received from there.
  const here = (await jobSourcing(yousef, small.job.id)).lines[small.part].po!;
  assert.equal(here.id, po1.id); assert.ok(here.lineId); assert.equal(here.status, "approved");
  const pu = await import("../lib/services/purchasing");
  await pu.receiveGoods(yousef, po1.id, { qty: { [here.lineId!]: here.toReceive } });
  assert.equal((await jobSourcing(yousef, small.job.id)).lines[small.part], undefined, "received: nothing left to find");

  const big = await jobWithPart("SRC-PO2", {});
  const po2 = await orderPartForLine(yousef, big.part, { supplier_id: supplier, unit_price: "3000" });
  assert.equal(po2.status, "pending");
  assert.equal(po2.headOffice, true);
  const task = (await adminQuery(
    `SELECT t.step_name FROM approval_task t JOIN approval_request r ON r.id = t.request_id WHERE r.doc_type = 'purchase_order' AND r.doc_id = $1 AND t.status = 'pending'`, [po2.id]))[0];
  assert.match(task.step_name, /Head office/);
  assert.match((await jobSourcing(yousef, big.job.id)).lines[big.part].status!, /waiting for approval: Head office/);

  // Admin raises the limit: the same order would now be the branch's own.
  await adminQuery("UPDATE setting SET value = to_jsonb('5000'::text) WHERE key = 'purchasing.head_office_limit' AND branch_id IS NULL");
  const mid = await jobWithPart("SRC-PO3", {});
  const po3 = await orderPartForLine(yousef, mid.part, { supplier_id: supplier, unit_price: "3000" });
  assert.equal(po3.headOffice, false);
  assert.equal(po3.status, "approved");
});
