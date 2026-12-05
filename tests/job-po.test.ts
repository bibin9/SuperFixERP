// Client, 5 Dec: "raise a purchase order from the job card" in a side panel, for any part, consumable or outside-work
// line of the job, and the order's status shows on each job line.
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
import { jobSourcing } from "../lib/services/part-sourcing";
import { jobPoForm, raiseJobPo, jobLinePos, poLineText, jobPartsFlow, partNextStep, needsOrder } from "../lib/services/job-po";
import { issueToJobLine } from "../lib/services/stock";
import * as pu from "../lib/services/purchasing";

const fails = (p: Promise<unknown>, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && (!msg || msg.test(e.message)));
let cust: string, veh: string, service: string, yas: string, supplier: string;

before(async () => {
  await resetTestDb(true);
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
  service = (await adminQuery("SELECT id FROM service WHERE active ORDER BY name_en LIMIT 1"))[0].id;
  yas = await branchId("YAS");
  supplier = (await adminQuery("SELECT id FROM supplier WHERE active ORDER BY name_en LIMIT 1"))[0].id;
});
after(async () => { await closePool(); });

/** A job with labour, a part (stock here as given, quantity 2) and an outside-work line, all approved, car checked in. */
async function job(partNo: string, onHand: number) {
  const item = (await adminQuery(
    "INSERT INTO item (part_no, description, list_price, vat_code, item_type, category, preferred_supplier_id) VALUES ($1, $2, 200, 'SR', 'stock', 'parts', $3) RETURNING id",
    [partNo, `Brake pad ${partNo}`, supplier]))[0].id;
  await adminQuery("INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) VALUES ($1, $2, $3, 80)", [item, yas, onHand]);
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-06T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Brakes", source: "walk_in" });
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: service });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: item, qty: "2" });
  await addEnquiryLine(priya, e.id, { line_type: "outside", description: "Disc skimming at machine shop", unit_price: "150" });
  const q = await saveQuotation(priya, e.id, {});
  const ls = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [q.id]);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l) => [l.id, "approved"])), "in_person", null);
  const j = await createJobCard(priya, e.id, { odometer_in: "120000" });
  const lines = await adminQuery("SELECT id, line_type FROM job_line WHERE job_card_id = $1 AND NOT removed", [j.id]);
  const of = (t: string) => lines.find((l) => l.line_type === t)!.id as string;
  return { job: j, item, labour: of("labour"), part: of("part"), outside: of("outside") };
}

test("the side panel offers the part and outside-work lines (not labour), with what is short here", async () => {
  const { job: j, labour, part, outside } = await job("JPO-1", 0);
  const yousef = await ctxFor("yousef", "YAS");
  const f = await jobPoForm(yousef, j.id);
  assert.ok(f, "the branch manager can raise an order");
  const ids = f!.lines.map((l) => l.id);
  assert.ok(ids.includes(part) && ids.includes(outside));
  assert.ok(!ids.includes(labour), "labour is not bought from a supplier");
  const p = f!.lines.find((l) => l.id === part)!;
  assert.equal(p.shortHere, "2");
  assert.equal(p.open, "2");
  assert.equal(p.supplierId, supplier, "the part's preferred supplier is suggested");
  assert.equal(p.unitCost, "80.00", "its known cost is filled in");
  assert.ok(needsOrder(p), "short here: Raise purchase order is offered");
  // A technician does not raise orders: no panel.
  assert.equal(await jobPoForm(await ctxFor("ramesh", "YAS"), j.id), null);
});

test("one order for the ticked lines: linked to the job, the short part waits for it, and the status shows on the lines", async () => {
  const { job: j, part, outside } = await job("JPO-2", 0);
  const yousef = await ctxFor("yousef", "YAS");
  await fails(raiseJobPo(yousef, j.id, { supplier_id: supplier }, true), /Tick at least one line/);
  await fails(raiseJobPo(yousef, j.id, { [`pick.${part}`]: "on" }, true), /Choose the supplier/);
  const r = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`qty.${part}`]: "2", [`price.${part}`]: "75",
    [`pick.${outside}`]: "on", [`price.${outside}`]: "100" }, true);
  assert.equal(r.status, "approved", "no PO approval by default: the order is placed");
  const pl = await adminQuery("SELECT job_line_id, item_id, description, qty, unit_price FROM po_line WHERE po_id = $1 ORDER BY line_no", [r.id]);
  assert.equal(pl.length, 2);
  assert.equal(pl[0].job_line_id, part);
  assert.equal(Number(pl[0].unit_price), 75);
  assert.equal(pl[1].job_line_id, outside);
  assert.equal(pl[1].item_id, null, "outside work is a described (non-stock) line");
  assert.match(pl[1].description, /Disc skimming/);
  // The part's back order now names the order, so the existing "Part on its way" popup follows it.
  const s = (await jobSourcing(yousef, j.id)).lines[part];
  assert.equal(s.sourceType, "po");
  assert.equal(s.sourceRef, r.docNo);
  // Status on each line.
  const pos = await jobLinePos(yousef, j.id);
  assert.equal(pos[part][0].docNo, r.docNo);
  assert.equal(poLineText(pos[part][0]), `${r.docNo} · Ordered · 0 of 2 received`);
  assert.equal(pos[outside][0].status, "approved");
  // Already fully on order: refused, and the panel shows nothing left to order.
  await fails(raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "75" }, true), /already on order/);
  const f = await jobPoForm(yousef, j.id);
  assert.equal(f!.lines.find((l) => l.id === part)!.open, "0");
  // Received: the part is kept for the job and the line shows it.
  const anil = await ctxFor("anil", "YAS");
  const poLines = await adminQuery("SELECT id FROM po_line WHERE po_id = $1 ORDER BY line_no", [r.id]);
  await pu.receiveGoods(anil, r.id, { qty: { [poLines[0].id]: "2", [poLines[1].id]: "1" }, request_key: crypto.randomUUID() });
  const sc = await adminQuery("SELECT qty, back_ordered FROM stock_commitment WHERE job_line_id = $1 AND status = 'active'", [part]);
  assert.equal(Number(sc[0].back_ordered), 0);
  const after = await jobLinePos(yousef, j.id);
  assert.equal(poLineText(after[part][0]), `${r.docNo} · Received · 2 of 2 received`);
});

test("more than is left is refused; a draft is kept as a draft; a cancelled order frees the line again", async () => {
  const { job: j, part, outside } = await job("JPO-3", 5);
  const yousef = await ctxFor("yousef", "YAS");
  assert.ok(!needsOrder((await jobPoForm(yousef, j.id))!.lines.find((l) => l.id === part)!), "in stock here: no Raise purchase order needed for it");
  await fails(raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`qty.${part}`]: "3" }, true), /only 2 is left/);
  const d = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`qty.${part}`]: "1", [`price.${part}`]: "70" }, false);
  assert.equal(d.status, "draft");
  assert.equal((await jobLinePos(yousef, j.id))[part][0].status, "draft");
  // In stock here, so nothing was back-ordered: the commitment is not touched.
  assert.equal((await adminQuery("SELECT source_ref FROM stock_commitment WHERE job_line_id = $1 AND status = 'active'", [part]))[0]?.source_ref ?? null, null);
  // No cost known for the outside work and none typed: the order stays a draft even when placing it.
  const z = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${outside}`]: "on" }, true);
  assert.equal(z.status, "draft");
  assert.ok(z.noCost);
  await pu.cancelPo(await ctxFor("admin", "YAS"), d.id);
  const f = await jobPoForm(yousef, j.id);
  assert.equal(f!.lines.find((l) => l.id === part)!.open, "2", "a cancelled order no longer counts as on order");
});

test("only someone who may raise orders at the job's branch, and only while the job is open", async () => {
  const { job: j, part } = await job("JPO-4", 0);
  await fails(raiseJobPo(await ctxFor("ramesh", "YAS"), j.id, { supplier_id: supplier, [`pick.${part}`]: "on" }, true));
  await fails(raiseJobPo(await ctxFor("omar", "QUS"), j.id, { supplier_id: supplier, [`pick.${part}`]: "on" }, true));
  await adminQuery("UPDATE job_card SET status = 'closed' WHERE id = $1", [j.id]);
  const yousef = await ctxFor("yousef", "YAS");
  await fails(raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "50" }, true), /only while it is open/);
  assert.equal(await jobPoForm(yousef, j.id), null);
});

test("the parts panel walks each line through order, receive and issue with one next step", async () => {
  const { job: j, part, outside } = await job("JPO-5", 0);
  const yousef = await ctxFor("yousef", "YAS");
  const step = async (lineId: string) => partNextStep((await jobPartsFlow(yousef, j.id)).rows.find((r) => r.id === lineId)!);
  assert.equal((await step(part)).action, "order");
  assert.match((await step(part)).text, /Not in stock here \(2 short\)/);
  const d = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${part}`]: "on", [`price.${part}`]: "75" }, false);
  assert.equal((await step(part)).action, "place");
  await pu.submitPo(yousef, d.id);
  const s = await step(part);
  assert.equal(s.action, "receive");
  assert.equal(s.po!.toReceive, "2");
  const anil = await ctxFor("anil", "YAS");
  await pu.receiveGoods(anil, d.id, { qty: { [s.po!.poLineId]: "2" }, request_key: crypto.randomUUID() });
  assert.equal((await step(part)).action, "issue", "received: the next step is to issue it to the job");
  await issueToJobLine(anil, part, "2");
  assert.equal((await step(part)).text, "Done: issued to the job");
  // Outside work: ordered and received is the end, nothing is issued.
  const o = await raiseJobPo(yousef, j.id, { supplier_id: supplier, [`pick.${outside}`]: "on", [`price.${outside}`]: "100" }, true);
  const os = await step(outside);
  assert.equal(os.action, "receive");
  await pu.receiveGoods(anil, o.id, { qty: { [os.po!.poLineId]: "1" }, request_key: crypto.randomUUID() });
  assert.match((await step(outside)).text, /Done: received/);
  // Everything ordered: the Raise purchase order form has nothing left to order.
  const f = await jobPoForm(yousef, j.id);
  assert.ok(f!.lines.every((l) => Number(l.open) === 0));
});

test("stuck cases on the parts panel: the part at another branch (transfer, then receive it here), a typed receipt, no store permission", async () => {
  const qus = await branchId("QUS");
  const { job: j, part } = await job("JPO-6", 0);
  await adminQuery("INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) SELECT item_id, $2, 5, 80 FROM job_line WHERE id = $1", [part, qus]);
  const admin = await ctxFor("admin", "YAS");
  const row = async () => (await jobPartsFlow(admin, j.id)).rows.find((r) => r.id === part)!;
  let r = await row();
  assert.deepEqual(r.elsewhere.map((e) => [e.code, e.free]), [["QUS", "5"]]);
  assert.match(partNextStep(r).text, /QUS has 5: ask for a transfer, or order it/);
  const { requestPartFromBranch } = await import("../lib/services/part-sourcing");
  const so = await import("../lib/services/stock-ops");
  const t = await requestPartFromBranch(admin, part, qus);
  const tid = (await adminQuery("SELECT id FROM transfer WHERE doc_no = $1", [t.docNo]))[0].id;
  assert.equal(partNextStep(await row()).action, "transfer", "requested: waiting for the other branch");
  const task = (await adminQuery(`SELECT t.id FROM approval_task t JOIN approval_request r ON r.id = t.request_id WHERE r.doc_type = 'stock_transfer' AND r.doc_id = $1 AND t.status = 'pending'`, [tid]))[0];
  if (task) { const { act } = await import("../lib/services/workflow"); await act(await ctxFor("omar", "QUS"), task.id, "approved"); }
  assert.equal((await adminQuery("SELECT status FROM transfer WHERE id = $1", [tid]))[0].status, "approved");
  {
    await so.dispatchTransfer(await ctxFor("omar", "QUS"), tid);
    r = await row();
    assert.equal(partNextStep(r).action, "transfer_receive");
    await so.receiveTransfer(admin, tid, {}, {});
    assert.equal(partNextStep(await row()).action, "issue", "received from the other branch: issue it");
  }
  // A purchase for a stock part received as a typed line: the panel says why nothing can be issued.
  const k = await job("JPO-7", 0);
  const yousef = await ctxFor("yousef", "YAS");
  const po = await pu.createPo(yousef, { supplier_id: supplier });
  await adminQuery("INSERT INTO po_line (po_id, branch_id, line_no, description, qty, unit_price, discount, vat_code, net_amount, vat_amount, line_total, job_line_id, received_qty) VALUES ($1,$2,1,'Brake pads',2,10,0,'SR',20,1,21,$3,2)", [po.id, yas, k.part]);
  const kr = (await jobPartsFlow(yousef, k.job.id)).rows.find((x) => x.id === k.part)!;
  assert.deepEqual(kr.typedReceipts, [po.docNo]);
  // No store permission: the panel is still shown to the advisor, without the store's buttons.
  // A technician sees the parts of a job (read only): no buttons, and the job card still opens for them.
  const tech = await jobPartsFlow(await ctxFor("ramesh", "YAS"), k.job.id);
  assert.ok(tech.rows.some((r) => r.id === k.part));
  assert.ok(!tech.canIssue && !tech.canOrder && !tech.canReceive && !tech.canTransfer);
});
