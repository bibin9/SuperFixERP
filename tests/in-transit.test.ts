import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { inbox, act } from "../lib/services/workflow";
import { stockList, receiveStock } from "../lib/services/stock";
import { itemProfile } from "../lib/services/profile-history";
import { runReport } from "../lib/services/reports";
import * as so from "../lib/services/stock-ops";

// Client, 7 Dec: "stock is not showing anywhere while stock transit". Once dispatched, the parts now show as In transit
// at the receiving branch (stock by branch, item profile, both stock reports) until they are received.
let item: string, YAS: string, QUS: string;
const PART = "FLT-AIR-17801";
const transitAt = async (user: string, br: string) => {
  const rows = await stockList(await ctxFor(user, br), PART);
  return Number(rows.find((r) => r.branch_id === YAS)?.in_transit ?? 0);
};

before(async () => {
  await resetTestDb(true);
  item = (await adminQuery("SELECT id FROM item WHERE part_no = $1", [PART]))[0].id;
  YAS = await branchId("YAS"); QUS = await branchId("QUS");
});
after(async () => { await closePool(); });

test("in transit: nothing before dispatch, the dispatched quantity while on the way, the short quantity after receipt", async () => {
  const anil = await ctxFor("anil", "YAS");
  const t = await so.requestTransfer(anil, { from_branch_id: QUS, note: "in transit", lines: [{ item_id: item, qty: "4" }] });
  const omar = await ctxFor("omar", "QUS");
  for (const x of (await inbox(omar)).filter((x) => x.doc_type === "stock_transfer")) await act(omar, x.task_id, "approved");
  assert.equal(await transitAt("anil", "YAS"), 0, "approved but not dispatched: not in transit");

  const qusBefore = (await stockList(omar, PART)).find((r) => r.branch_id === QUS)!;
  await so.dispatchTransfer(omar, t.id);
  const qusAfter = (await stockList(omar, PART)).find((r) => r.branch_id === QUS)!;
  assert.equal(Number(qusAfter.on_hand), Number(qusBefore.on_hand) - 4, "left the supplying branch");
  assert.equal(Number(qusAfter.in_transit), 0, "in transit counts at the receiving branch, not twice");

  // Every role that can see stock sees the 4 on their way to YAS.
  for (const [u, br] of [["admin", "YAS"], ["yousef", "YAS"], ["anil", "YAS"], ["priya", "YAS"], ["omar", "QUS"]] as const)
    assert.equal(await transitAt(u, br), 4, `${u} sees 4 in transit`);
  const yasRow = (await stockList(anil, PART)).find((r) => r.branch_id === YAS)!;

  const prof = await itemProfile(anil, item);
  assert.equal(Number(prof.stock.find((s) => s.branch_id === YAS)!.in_transit), 4);
  const pt = prof.inTransit.find((x) => x.id === t.id)!;
  assert.ok(pt, "the transfer is listed on the item profile");
  assert.equal(pt.from_code, "QUS"); assert.equal(pt.to_code, "YAS"); assert.equal(Number(pt.qty), 4); assert.equal(pt.status, "dispatched");

  const admin = await ctxFor("admin", "YAS");
  const sb = await runReport(admin, "stock_by_branch", { branches: [YAS, QUS] });
  assert.equal(Number(sb.rows.find((r) => r.part_no === PART && r.branch === "YAS")!.in_transit), 4);
  assert.ok(sb.columns.some((c) => c.key === "in_transit"));
  const all = await runReport(admin, "stock_all_branches", { branches: [YAS, QUS] });
  assert.equal(Number(all.rows.find((r) => r.part_no === PART)!.in_transit), 4);

  // Received 3 of 4: the 3 move into on hand, the short 1 stays in transit (the ledger keeps it in 1320 too).
  const tl = (await adminQuery("SELECT id FROM transfer_line WHERE transfer_id = $1", [t.id]))[0];
  await so.receiveTransfer(anil, t.id, { [tl.id]: "3" }, { [tl.id]: "One box crushed" });
  const after = (await stockList(anil, PART)).find((r) => r.branch_id === YAS)!;
  assert.equal(Number(after.on_hand), Number(yasRow.on_hand) + 3);
  assert.equal(Number(after.in_transit), 1);
  const prof2 = await itemProfile(anil, item);
  const short = prof2.inTransit.find((x) => x.id === t.id)!;
  assert.equal(Number(short.qty), 1); assert.equal(short.status, "received"); assert.equal(short.short_reason, "One box crushed");
  const gl = await adminQuery("SELECT sum(l.debit - l.credit) v FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal j ON j.id = l.journal_id WHERE a.code = '1320' AND j.source_id = $1", [t.id]);
  assert.ok(Number(gl[0].v) > 0, "the short unit's value is still in Stock in transit");
});

test("in transit: a part never stocked at the receiving branch is listed there while on its way; a full receipt clears it", async () => {
  // A new part, stocked only at QUS (opening stock), never at YAS.
  const src = (await adminQuery("SELECT * FROM item WHERE part_no = $1", [PART]))[0];
  const fresh = (await adminQuery(
    `INSERT INTO item (part_no, description, uom, item_type, category, list_price) VALUES ('TRANSIT-NEW-1','Part only at QUS',$1,$2,$3,$4) RETURNING id, part_no`,
    [src.uom, src.item_type, src.category, src.list_price]))[0];
  await receiveStock(await ctxFor("omar", "QUS"), { item_id: fresh.id, qty: "2", unit_cost: "10", kind: "opening", ref: "test" });
  assert.equal((await adminQuery("SELECT count(*)::int n FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [fresh.id, YAS]))[0].n, 0);
  const anil = await ctxFor("anil", "YAS");
  const t = await so.requestTransfer(anil, { from_branch_id: QUS, lines: [{ item_id: fresh.id, qty: "1" }] });
  const omar = await ctxFor("omar", "QUS");
  for (const x of (await inbox(omar)).filter((x) => x.doc_type === "stock_transfer")) await act(omar, x.task_id, "approved");
  await so.dispatchTransfer(omar, t.id);
  const row = (await stockList(anil, fresh.part_no)).find((r) => r.branch_id === YAS);
  assert.ok(row, "listed at YAS with nothing on hand");
  assert.equal(Number(row!.on_hand), 0); assert.equal(Number(row!.in_transit), 1);
  await so.receiveTransfer(anil, t.id, {});
  const got = (await stockList(anil, fresh.part_no)).find((r) => r.branch_id === YAS)!;
  assert.equal(Number(got.on_hand), 1); assert.equal(Number(got.in_transit), 0);
  assert.equal((await itemProfile(anil, fresh.id)).inTransit.length, 0);
});
