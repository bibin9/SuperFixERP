// Client, 7 Dec: "we should be able to purchase other than stock items" and "non-inventory items: select inventory or
// non-inventory, the fields should change". An item is Inventory (Stock item, Consumable) or Non-inventory (Non-stock,
// Service item); a non-inventory item can name its expense account, and buying it never touches stock.
import "./env";
import crypto from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import * as pu from "../lib/services/purchasing";
import { saveMaster, masterDef } from "../lib/services/master-forms";
import { today } from "../lib/services/stock";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
const key = () => crypto.randomUUID();
let agmc: string, yas: string, oil: string, consumables: string, general: string, inventory: string;

before(async () => {
  await resetTestDb(true);
  agmc = await id("supplier", "code = $1", ["AGMC"]);
  yas = await branchId("YAS");
  oil = await id("item", "part_no = $1", ["FLT-OIL-90915"]);
  consumables = await id("account", "code = $1", ["5300"]);
  general = await id("account", "code = $1", ["5400"]);
  inventory = await id("account", "code = $1", ["1300"]);
});
after(async () => { await closePool(); });

const grnJournal = async (poId: string) => adminQuery(
  `SELECT a.code, l.debit, l.credit FROM journal j JOIN journal_line l ON l.journal_id = j.id JOIN account a ON a.id = l.account_id
    JOIN grn g ON g.id = j.source_id WHERE j.source_type = 'grn' AND g.po_id = $1 ORDER BY a.code`, [poId]);

test("item master: the fields of an inventory item and of a non-inventory item are marked to change with the type", () => {
  const d = masterDef("items");
  const f = (n: string) => d.fields.find((x) => x.name === n)!;
  assert.deepEqual(f("expense_account_id").showFor, { field: "item_type", values: ["non_stock", "service"] });
  for (const n of ["oem_part_no", "alt_part_nos", "tyre_size", "load_index", "speed_index", "warranty_months", "fits_vehicles"])
    assert.deepEqual(f(n).showFor, { field: "item_type", values: ["stock", "consumable"] }, n);
  // Nothing taken away: every earlier field is still on the form, with the same item types.
  for (const n of ["part_no", "description", "name_ar", "brand", "category", "uom", "list_price", "vat_code", "item_type", "preferred_supplier_id", "barcode"]) assert.ok(f(n), n);
  assert.deepEqual(f("item_type").values!.map((v) => v[0]), ["stock", "consumable", "non_stock", "service"]);
});

test("a non-inventory item is saved with its expense account; only an expense account is accepted", async () => {
  const admin = await ctxFor("admin", "YAS");
  const r = await saveMaster(admin, "items", { part_no: "NI-PAINT", description: "Body painting (outside)", category: "parts", uom: "EA", list_price: "0", vat_code: "SR", item_type: "non_stock", expense_account_id: consumables, active: "true" });
  const it = await one("SELECT item_type, expense_account_id FROM item WHERE id = $1", [JSON.parse(r.key)[0]]);
  assert.equal(it.item_type, "non_stock");
  assert.equal(it.expense_account_id, consumables);
  await rejects(saveMaster(admin, "items", { part_no: "NI-BAD", description: "Bad", category: "parts", uom: "EA", list_price: "0", vat_code: "SR", item_type: "service", expense_account_id: inventory, active: "true" }), "validation", /expense account/i);
  // An inventory item saves as before, with no expense account.
  const s = await saveMaster(admin, "items", { part_no: "INV-NEW-1", description: "Brake pad set", category: "parts", uom: "EA", list_price: "120", vat_code: "SR", item_type: "stock", active: "true" });
  assert.equal((await one("SELECT expense_account_id FROM item WHERE id = $1", [JSON.parse(s.key)[0]])).expense_account_id, null);
});

test("buying a non-inventory item: received with no stock movement, charged to its expense account, then billed", async () => {
  const anil = await ctxFor("anil", "YAS");
  const maryam = await ctxFor("maryam", "YAS");
  const paint = await id("item", "part_no = $1", ["NI-PAINT"]);
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [
    { item_id: paint, qty: "2", unit_price: "300", vat_code: "SR" },
    { item_id: "", description: "Towing", qty: "1", unit_price: "100", vat_code: "SR" },
    { item_id: oil, qty: "3", unit_price: "20", vat_code: "SR" }], true);
  assert.equal(po.status, "approved");
  const lines = await adminQuery("SELECT id, qty FROM po_line WHERE po_id = $1 ORDER BY line_no", [po.id]);
  const oilBefore = await one("SELECT coalesce(sum(on_hand),0) n FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [oil, yas]);
  await pu.receiveGoods(anil, po.id, { qty: Object.fromEntries(lines.map((l) => [l.id, String(l.qty)])), request_key: key() });
  // No stock for the non-inventory item; the stock part comes in as before.
  assert.equal((await one("SELECT count(*)::int n FROM stock_move WHERE item_id = $1", [paint])).n, 0);
  assert.equal((await one("SELECT count(*)::int n FROM stock_balance WHERE item_id = $1", [paint])).n, 0);
  const oilAfter = await one("SELECT coalesce(sum(on_hand),0) n FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [oil, yas]);
  assert.equal(Number(oilAfter.n) - Number(oilBefore.n), 3);
  // The journal: the item's own expense account 600, the described line to general expense 100, stock 60.
  const j = await grnJournal(po.id);
  assert.ok(j.some((x) => x.code === "5300" && Number(x.debit) === 600), JSON.stringify(j));
  assert.ok(j.some((x) => x.code === "5400" && Number(x.debit) === 100), JSON.stringify(j));
  assert.ok(j.some((x) => x.code === "1300" && Number(x.debit) === 60), JSON.stringify(j));
  const dr = j.reduce((s, x) => s + Number(x.debit), 0), cr = j.reduce((s, x) => s + Number(x.credit), 0);
  assert.equal(dr, cr);
  assert.equal(cr, 760);
  // The bill clears every line; the order is Billed.
  const poNo = (await one("SELECT doc_no FROM purchase_order WHERE id = $1", [po.id])).doc_no;
  const open = (await pu.unbilledLines(maryam, agmc)).filter((x) => x.po_no === poNo);
  assert.equal(open.length, 3);
  await pu.createBill(maryam, { supplier_id: agmc, supplier_invoice_no: `NI-${Date.now()}`, invoice_date: today(), lines: open.map((o) => ({ grn_line_id: o.id, qty: String(Number(o.open_qty)), unit_price: String(Number(o.unit_cost)) })) });
  assert.equal((await pu.getPo(maryam, po.id)).po.stage, "billed");
  void general;
});

test("a non-inventory item with no expense account goes to general expense, as before", async () => {
  const anil = await ctxFor("anil", "YAS");
  const admin = await ctxFor("admin", "YAS");
  const r = await saveMaster(admin, "items", { part_no: "NI-TOW", description: "Towing service", category: "parts", uom: "EA", list_price: "0", vat_code: "SR", item_type: "service", active: "true" });
  const tow = JSON.parse(r.key)[0];
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: tow, qty: "1", unit_price: "80", vat_code: "SR" }], true);
  const l = await one("SELECT id FROM po_line WHERE po_id = $1", [po.id]);
  await pu.receiveGoods(anil, po.id, { qty: { [l.id]: "1" }, request_key: key() });
  const j = await grnJournal(po.id);
  assert.ok(j.some((x) => x.code === "5400" && Number(x.debit) === 80), JSON.stringify(j));
  assert.equal((await one("SELECT count(*)::int n FROM stock_move WHERE item_id = $1", [tow])).n, 0);
});
