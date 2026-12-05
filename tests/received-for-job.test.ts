// Client, 5 Dec (HQ-0013): a part bought for the job on a non-stock order line (a non-stock item, or a line typed
// without an item) brings no stock in. Received, it goes straight to the job line, so the job is not stuck on
// "Issue the parts". Stock parts on a normal order are unchanged: received into the store, then issued.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resetTestDb, adminQuery, id, branchId, createJobCard } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { saveQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { createQuotation } from "../lib/services/quote-flow";
import { jobSourcing } from "../lib/services/part-sourcing";
import { raiseJobPo, jobPartsFlow, partNextStep, needsOrder, jobPoForm } from "../lib/services/job-po";
import { issueToJobLine, returnFromJobLine } from "../lib/services/stock";
import * as pu from "../lib/services/purchasing";
import * as ws from "../lib/services/workshop";

const fails = (p: Promise<unknown>, msg?: RegExp) => assert.rejects(p, (e: unknown) => e instanceof AppError && (!msg || msg.test(e.message)));
let cust: string, veh: string, service: string, yas: string, supplier: string, odo = 130000;
before(async () => {
  await resetTestDb(true);
  cust = await id("customer", "first_name = $1", ["Fatima"]); veh = await id("vehicle", "plate_number = $1", ["77120"]);
  service = (await adminQuery("SELECT id FROM service WHERE active ORDER BY name_en LIMIT 1"))[0].id;
  yas = await branchId("YAS");
  supplier = (await adminQuery("SELECT id FROM supplier WHERE active ORDER BY name_en LIMIT 1"))[0].id;
});
after(async () => { await closePool(); });

/** A job with labour and one part line of the given item type (quantity 1), approved, car checked in. */
async function job(partNo: string, itemType: "stock" | "non_stock", onHand = 0) {
  const item = (await adminQuery(
    "INSERT INTO item (part_no, description, list_price, vat_code, item_type, category, preferred_supplier_id) VALUES ($1, $2, 200, 'SR', $3, 'parts', $4) RETURNING id",
    [partNo, `Toy ${partNo}`, itemType, supplier]))[0].id;
  if (onHand) await adminQuery("INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) VALUES ($1, $2, $3, 80)", [item, yas, onHand]);
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-06T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Parts", source: "walk_in" });
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: item, qty: "1" });
  await addEnquiryLine(priya, e.id, { line_type: "outside", description: "Machine shop", unit_price: "150" });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [q.id]);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l) => [l.id, "approved"])), "in_person", null);
  odo += 10;
  const j = await createJobCard(priya, e.id, { odometer_in: String(odo) });
  const lines = await adminQuery("SELECT id, line_type FROM job_line WHERE job_card_id = $1 AND NOT removed", [j.id]);
  const of = (t: string) => lines.find((l) => l.line_type === t)!.id as string;
  return { job: j, item, labour: of("labour"), part: of("part"), outside: of("outside") };
}
const jobStatus = async (id: string) => (await adminQuery("SELECT status FROM job_card WHERE id = $1", [id]))[0].status;
const line = async (id: string) => (await adminQuery("SELECT issued_qty FROM job_line WHERE id = $1", [id]))[0];
const commitment = async (id: string) => (await adminQuery("SELECT qty, back_ordered, status FROM stock_commitment WHERE job_line_id = $1 ORDER BY created_at DESC LIMIT 1", [id]))[0];
const rowOf = async (ctx: Awaited<ReturnType<typeof ctxFor>>, jobId: string, lineId: string) => (await jobPartsFlow(ctx, jobId)).rows.find((r) => r.id === lineId)!;
async function receiveAll(poId: string) {
  const pl = await adminQuery("SELECT id, qty FROM po_line WHERE po_id = $1", [poId]);
  await pu.receiveGoods(await ctxFor("anil", "YAS"), poId, { qty: Object.fromEntries(pl.map((l) => [l.id, String(Number(l.qty))])), request_key: crypto.randomUUID() });
}

test("HQ-0013: a non-stock part ordered from the job card is on the job once received, and the job moves on", async () => {
  const { job: j, item, labour, part, outside } = await job("TOY-1", "non_stock");
  assert.equal(await jobStatus(j.id), "awaiting_parts");
  const yousef = await ctxFor("yousef", "YAS");
  // Before: it needs ordering, and the Parts panel counts it as a step to do (it used to say "Outside work").
  assert.ok((await jobPoForm(yousef, j.id))!.lines.filter(needsOrder).some((l) => l.id === part));
  const before = partNextStep(await rowOf(yousef, j.id, part));
  assert.equal(before.action, "order"); assert.match(before.text, /Not a stock part/);
  const po = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "40", [`pick.${outside}`]: "on", [`price.${outside}`]: "100" }, true);
  assert.equal(po.status, "approved");
  await receiveAll(po.id);
  // After: issued 1 of 1, nothing waiting, no stock booked for the item, the panel says Done.
  assert.equal(await jobStatus(j.id), "approved", "all parts are here: no longer Awaiting parts");
  assert.equal(Number((await line(part)).issued_qty), 1);
  const sc = await commitment(part);
  assert.equal(sc.status, "issued"); assert.equal(Number(sc.back_ordered), 0);
  assert.equal((await adminQuery("SELECT count(*) n FROM stock_move WHERE item_id = $1", [item]))[0].n, "0");
  assert.equal(partNextStep(await rowOf(yousef, j.id, part)).text, "Done: received for the job (nothing to issue)");
  assert.equal((await jobSourcing(yousef, j.id)).lines[part], undefined, "no more 'Not in stock here: 1 short'");
  assert.equal(Number((await line(outside)).issued_qty), 0, "outside work is not a part: nothing changes on it");
  const audit = await adminQuery("SELECT changes FROM audit_log WHERE entity = 'job_line' AND entity_id = $1 AND action = 'received_for_job'", [part]);
  assert.equal(audit.length, 1);
  // The parts-first rule is met, so technicians can be assigned.
  assert.equal(await ws.assignLines(await ctxFor("priya", "YAS"), j.id, [labour], [(await ctxFor("ramesh", "YAS")).userId]), 1);
  // It never came from the store, so it cannot go back into it; and nothing more can be issued.
  await fails(returnFromJobLine(await ctxFor("anil", "YAS"), part, "1"), /came from the store/);
  await fails(issueToJobLine(await ctxFor("anil", "YAS"), part, "1"), /more than the line quantity/);
  // Journal: cost of sales at the receipt, as before (no work in progress, no stock).
  const jr = await adminQuery("SELECT sum(l.debit) d, sum(l.credit) c FROM journal j JOIN journal_line l ON l.journal_id = j.id WHERE j.source_type = 'grn' AND j.narration LIKE '%' || $1", [po.docNo]);
  assert.equal(Number(jr[0].d), Number(jr[0].c));
});

test("a stock part received on a line typed without an item also goes to the job; part received counts only what came", async () => {
  const { job: j, part } = await job("TOY-2", "stock");
  const yousef = await ctxFor("yousef", "YAS");
  const po = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "40" }, true);
  // Someone retyped the line by hand: no item on the order line.
  await adminQuery("UPDATE po_line SET item_id = NULL, description = 'Toy TOY-2 (typed)' WHERE po_id = $1", [po.id]);
  await receiveAll(po.id);
  assert.equal(Number((await line(part)).issued_qty), 1);
  assert.equal((await commitment(part)).status, "issued");
  assert.equal(partNextStep(await rowOf(yousef, j.id, part)).text, "Done: issued to the job");
});

test("unchanged: a stock part on a normal order goes into the store, kept for the job, then the store issues it", async () => {
  const { job: j, item, part } = await job("TOY-3", "stock");
  const yousef = await ctxFor("yousef", "YAS");
  const po = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "40" }, true);
  await receiveAll(po.id);
  assert.equal(Number((await line(part)).issued_qty), 0, "a stock part is issued by the store, not on receipt");
  assert.equal(await jobStatus(j.id), "approved", "the part is here (kept for the job): no longer Awaiting parts");
  const sc = await commitment(part);
  assert.equal(sc.status, "active"); assert.equal(Number(sc.qty), 1); assert.equal(Number(sc.back_ordered), 0);
  assert.equal(partNextStep(await rowOf(yousef, j.id, part)).action, "issue");
  await issueToJobLine(await ctxFor("anil", "YAS"), part, "1");
  assert.equal(Number((await line(part)).issued_qty), 1);
  // And it can still go back to the store as before.
  await returnFromJobLine(await ctxFor("anil", "YAS"), part, "1");
  assert.equal(Number((await adminQuery("SELECT on_hand FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [item, yas]))[0].on_hand), 1);
});

test("migration 065 brings parts already received that way (before the fix) onto their job lines, once", async () => {
  const { job: j, part } = await job("TOY-4", "non_stock");
  const yousef = await ctxFor("yousef", "YAS");
  const po = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "40" }, true);
  await receiveAll(po.id);
  // Put the line back the way the old receipt left it (as on HQ-0013): received, issued 0, 1 still waiting.
  await adminQuery("UPDATE job_line SET issued_qty = 0 WHERE id = $1", [part]);
  await adminQuery("UPDATE stock_commitment SET status = 'active', back_ordered = 1, qty = 0, closed_at = NULL WHERE job_line_id = $1", [part]);
  assert.equal(partNextStep(await rowOf(yousef, j.id, part)).text, "Done: received for the job (nothing to issue)");
  assert.ok((await jobSourcing(yousef, j.id)).lines[part], "the stuck state: '1 short' on the line");
  const sql = readFileSync("db/migrations/065_received_for_job_lines.sql", "utf8");
  await adminQuery(sql);
  assert.equal(Number((await line(part)).issued_qty), 1);
  assert.equal((await commitment(part)).status, "issued");
  assert.equal((await jobSourcing(yousef, j.id)).lines[part], undefined);
  await adminQuery(sql); // running it again changes nothing
  assert.equal(Number((await line(part)).issued_qty), 1);
  assert.equal((await adminQuery("SELECT count(*) n FROM audit_log WHERE entity_id = $1 AND action = 'received_for_job'", [part]))[0].n, "2");
});

test("Awaiting parts goes back to Approved when the parts are here; a status set by hand is left alone", async () => {
  const a = await job("TOY-6", "stock");
  assert.equal(await jobStatus(a.job.id), "awaiting_parts");
  // A stock receipt (here: opening stock / receipt without an order) fills the back order: the job is Approved again.
  await adminQuery("UPDATE job_card SET status = 'awaiting_parts' WHERE id = $1", [a.job.id]);
  const { receiveStock } = await import("../lib/services/stock");
  await receiveStock(await ctxFor("anil", "YAS"), { item_id: a.item, qty: "1", unit_cost: "50", kind: "receipt" });
  assert.equal(await jobStatus(a.job.id), "approved");
  const hist = await adminQuery("SELECT reason FROM job_status_history WHERE job_card_id = $1 AND to_status = 'approved' ORDER BY at DESC, id DESC LIMIT 1", [a.job.id]);
  assert.equal(hist[0].reason, "All parts are here");
  // Set by hand (no back-ordered part): the migration leaves it.
  const b = await job("TOY-7", "stock", 5);
  await adminQuery("UPDATE job_card SET status = 'awaiting_parts' WHERE id = $1", [b.job.id]);
  await adminQuery("INSERT INTO job_status_history (job_card_id, branch_id, from_status, to_status, reason) SELECT id, branch_id, 'approved', 'awaiting_parts', 'Waiting for the customer to bring the part' FROM job_card WHERE id = $1", [b.job.id]);
  await adminQuery(readFileSync("db/migrations/065_received_for_job_lines.sql", "utf8"));
  assert.equal(await jobStatus(b.job.id), "awaiting_parts");
});

test("supplier bill entered: the order is Billed and no longer asks for the bill (only while something received is unbilled)", async () => {
  const { job: j, part } = await job("TOY-5", "non_stock");
  const maryam = await ctxFor("maryam", "YAS");
  const po = await raiseJobPo(await ctxFor("yousef", "YAS"), j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "40" }, true);
  const pl = await adminQuery("SELECT id FROM po_line WHERE po_id = $1", [po.id]);
  await pu.receiveGoods(await ctxFor("anil", "YAS"), po.id, { qty: { [pl[0].id]: "1" }, request_key: crypto.randomUUID() });
  const before = (await pu.getPo(maryam, po.id)).po;
  assert.equal(before.stage, "pending_billing"); assert.equal(Number(before.unbilled_qty), 1, "received, not billed: the page offers Enter the supplier's bill");
  const gl = (await adminQuery("SELECT gl.id, gl.unit_cost FROM grn_line gl JOIN grn g ON g.id = gl.grn_id WHERE g.po_id = $1", [po.id]))[0];
  await pu.createBill(maryam, { supplier_id: supplier, supplier_invoice_no: `INV-${Date.now()}`, invoice_date: "2026-12-05", lines: [{ grn_line_id: gl.id, qty: "1", unit_price: String(gl.unit_cost) }] });
  const after = (await pu.getPo(maryam, po.id)).po;
  assert.equal(after.stage, "billed"); assert.equal(Number(after.unbilled_qty), 0, "billed: the page no longer asks for the bill");
});
