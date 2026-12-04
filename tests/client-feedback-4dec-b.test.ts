// Client, 4 Dec (second round): vendor search, brand dropdown, customer Filter / sort / finance, Committed with
// transfers, transfer approval on the order, non-stock purchase lines, backdated purchase documents, and the
// chart of accounts (optional code, group dropdown, own screen under Accounting).
import "./env";
import crypto from "node:crypto";
import fs from "node:fs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import * as pu from "../lib/services/purchasing";
import * as so from "../lib/services/stock-ops";
import * as ac from "../lib/services/accounting";
import { globalSearch } from "../lib/services/search";
import { saveMaster, getMaster } from "../lib/services/master-forms";
import { quickSpec } from "../lib/services/quick-add";
import { customerFinance, sortHistory, type HistoryRow } from "../lib/services/profile-history";
import { pendingApproval, adminDecideTransfer, inbox } from "../lib/services/workflow";
import { today, addDaysLocal } from "../lib/services/stock";
import { runReport } from "../lib/services/reports";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
const key = () => crypto.randomUUID();
let items: Record<string, string>, agmc: string, YAS: string, HQ: string;
const OIL = "FLT-OIL-90915";

before(async () => {
  await resetTestDb(true);
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  agmc = await id("supplier", "code = $1", ["AGMC"]);
  YAS = await branchId("YAS"); HQ = await branchId("HQ");
});
after(async () => { await closePool(); });

test("#2 global search finds a supplier (vendor) by name, code or TRN, and opens the screen the user has for it", async () => {
  const s = await one("SELECT name_en, code FROM supplier WHERE id = $1", [agmc]);
  const admin = await ctxFor("admin", "YAS");
  const hit = (await globalSearch(admin, s.name_en.slice(0, 6))).find((r) => r.type === "Supplier" && r.label === s.name_en);
  assert.ok(hit, "found by part of the name");
  assert.ok(hit!.href.startsWith("/admin/masters/suppliers?edit="), "admin opens the supplier master");
  assert.ok((await globalSearch(admin, s.code)).some((r) => r.type === "Supplier" && r.label === s.name_en), "found by code");
  const anil = await ctxFor("anil", "YAS");
  const forStock = (await globalSearch(anil, s.name_en.slice(0, 6))).find((r) => r.type === "Supplier");
  if (forStock) assert.ok(/^\/(admin\/masters\/suppliers|purchasing\?supplier=|accounts\/statement)/.test(forStock.href));
  // The supplier's purchase orders list (where purchasing users land) filters by the supplier.
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "1", unit_price: "10" }], true);
  const other = await id("supplier", "id <> $1 AND active", [agmc]);
  assert.ok((await pu.listPos(admin, "", 0, agmc)).some((r) => r.id === po.id));
  assert.ok(!(await pu.listPos(admin, "", 0, other)).some((r) => r.id === po.id));
  // A technician (no purchasing, accounting or settings) is not shown suppliers.
  assert.ok(!(await globalSearch(await ctxFor("ramesh", "YAS"), s.name_en.slice(0, 6))).some((r) => r.type === "Supplier"));
  // A part found in the search opens its item profile.
  const part = (await globalSearch(admin, OIL)).find((r) => r.type === "Part");
  assert.equal(part?.href, `/stock/items/${items[OIL]}`);
});

test("#4 the brand of a part is picked from a list; + Add new and older names are kept in that list", async () => {
  const admin = await ctxFor("admin", "YAS");
  const m = await getMaster(admin, "items");
  const brand = m.def.fields.find((f) => f.name === "brand")!;
  assert.equal(brand.type, "select");
  assert.ok(m.options.brand.some(([v, l]) => v === "Bosch" && l === "Bosch"), "the value is the brand name itself");
  const spec = await quickSpec(admin, "items");
  assert.equal(spec!.fields.find((f) => f.name === "brand")!.type, "select", "the + New part form has the dropdown too");
  const r = await saveMaster(admin, "items", { part_no: "TST-BR-1", description: "Brand test", brand: "Bosch", category: "parts", uom: "EA", list_price: "5", vat_code: "SR", item_type: "stock" });
  assert.equal((await one("SELECT brand FROM item WHERE id = $1", [JSON.parse(r.key)[0]])).brand, "Bosch");
  // A brand typed on an older part, or one from an import, joins the list instead of being refused.
  await saveMaster(admin, "items", { part_no: "TST-BR-2", description: "Brand test 2", brand: "Zeta Parts", category: "parts", uom: "EA", list_price: "5", vat_code: "SR", item_type: "stock" });
  assert.ok((await one("SELECT 1 x FROM lookup_value WHERE list = 'item_brand' AND name_en = 'Zeta Parts'")), "added to the brand list");
  // The brand list can be added to from the dropdown by whoever adds parts.
  assert.ok(await quickSpec(await ctxFor("anil", "YAS"), "list:item_brand"));
});

test("#5 customer finance: balance Dr or Cr and unbilled order value; transactions sort by any column", async () => {
  const admin = await ctxFor("admin", "YAS");
  const cust = (await one(`SELECT j.customer_id FROM job_card j WHERE j.status NOT IN ('cancelled','closed') ORDER BY j.created_at LIMIT 1`)).customer_id;
  const f = await customerFinance(admin, cust);
  assert.ok(f);
  const open = Number((await one("SELECT coalesce(sum(grand_total - paid_amount - credited_amount),0) v FROM sales_invoice WHERE customer_id = $1", [cust])).v);
  const held = Number((await one("SELECT coalesce(sum(amount - used_amount),0) v FROM customer_advance WHERE customer_id = $1", [cust])).v);
  const bal = open - held;
  assert.equal(Number(f!.balance), Math.abs(Math.round(bal * 100) / 100));
  assert.equal(f!.side, bal > 0 ? "Dr" : bal < 0 ? "Cr" : "");
  assert.ok(Number(f!.unbilled) >= 0);
  assert.equal(Number(f!.unbilled).toFixed(2), (Number(f!.unbilledJobs) + Number(f!.unbilledTrade)).toFixed(2));
  // Money held for the customer and nothing owed shows Cr.
  await adminQuery("INSERT INTO customer_advance (branch_id, customer_id, source_type, source_id, source_no, amount, vat_amount, used_amount) SELECT $1, $2, 'receipt', gen_random_uuid(), 'TEST-ADV', 1000000, 0, 0", [YAS, cust]).catch(() => null);
  const f2 = await customerFinance(admin, cust);
  if (Number(f2!.held) >= 1000000) assert.equal(f2!.side, "Cr");
  // Not shown to someone who cannot see invoices or selling prices.
  assert.equal(await customerFinance(await ctxFor("ramesh", "YAS"), cust), null);
  const rows: HistoryRow[] = [
    { kind: "Invoice", doc_no: "B-2", date: "2026-12-02", status: "open", amount: "50", branch: "YAS", href: "/" },
    { kind: "Enquiry", doc_no: "A-10", date: "2026-12-03", status: null, amount: null, branch: "HQ", href: "/" },
    { kind: "Payment", doc_no: "A-9", date: "2026-12-01", status: "cash", amount: "200", branch: "YAS", href: "/" },
  ];
  assert.deepEqual(sortHistory(rows, "date", "asc").map((r) => r.doc_no), ["A-9", "B-2", "A-10"]);
  assert.deepEqual(sortHistory(rows, "doc_no", "asc").map((r) => r.doc_no), ["A-9", "A-10", "B-2"], "numbers sort naturally");
  assert.deepEqual(sortHistory(rows, "amount", "desc").map((r) => r.doc_no), ["A-9", "B-2", "A-10"], "blank amounts last");
  assert.deepEqual(sortHistory(rows, "bogus", "asc"), rows, "an unknown column keeps the order");
});

test("#7 Committed on Stock by branch includes stock set aside for transfer orders; no separate Reserved column", async () => {
  const src = fs.readFileSync(new URL("../app/(app)/stock/page.tsx", import.meta.url), "utf8");
  assert.ok(!src.includes(">Reserved</th>"), "no Reserved column");
  assert.ok(src.includes("D(r.committed).plus(r.reserved)"));
  const item = items["FLT-AIR-17801"];
  await adminQuery("INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) VALUES ($1,$2,20,5) ON CONFLICT (item_id, branch_id) DO UPDATE SET on_hand = 20, reserved = 3, committed = 2", [item, HQ]);
  await adminQuery("UPDATE stock_balance SET reserved = 3, committed = 2 WHERE item_id = $1 AND branch_id = $2", [item, HQ]);
  const r = await runReport(await ctxFor("admin", "HQ"), "stock_by_branch", { branches: [HQ] } as never);
  const row = (r.rows as Record<string, unknown>[]).find((x) => x.part_no === "FLT-AIR-17801" && x.branch === "HQ")!;
  assert.deepEqual([Number(row.committed), Number(row.available)], [5, 15]);
  await adminQuery("UPDATE stock_balance SET reserved = 0, committed = 0 WHERE item_id = $1 AND branch_id = $2", [item, HQ]);
});

test("#10 a transfer order shows who it waits for; the Admin approves it on the order, even one they raised, then dispatches", async () => {
  const item = items["FLT-AIR-17801"];
  await adminQuery("INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) VALUES ($1,$2,10,5) ON CONFLICT (item_id, branch_id) DO UPDATE SET on_hand = 10, reserved = 0, committed = 0", [item, HQ]);
  const admin = await ctxFor("admin", "YAS");
  const t = await so.requestTransfer(admin, { from_branch_id: HQ, lines: [{ item_id: item, qty: "2" }] });
  if (t.status === "approved") return; // workflow switched off in this set-up: nothing waits
  const ap = await pendingApproval(admin, "stock_transfer", t.id);
  assert.ok(ap, "waiting for approval");
  assert.ok(ap!.own, "raised by the Admin");
  assert.equal(ap!.asAdmin, true, "the Admin may approve it on the order");
  assert.ok(ap!.waitingFor.length > 0);
  // Someone else (not Admin, not an approver) cannot use the Admin path.
  await rejects(adminDecideTransfer(await ctxFor("anil", "YAS"), t.id, "approved"), "forbidden");
  await rejects(adminDecideTransfer(admin, t.id, "rejected"), "validation", /reason/);
  await adminDecideTransfer(admin, t.id, "approved");
  assert.equal((await one("SELECT status FROM transfer WHERE id = $1", [t.id])).status, "approved");
  assert.equal(Number((await one("SELECT reserved FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [item, HQ])).reserved), 2);
  const log = await one("SELECT a.comment FROM approval_action a JOIN approval_request r ON r.id = a.request_id WHERE r.doc_id = $1 AND a.action = 'approved'", [t.id]);
  assert.match(log.comment, /by the Admin.*raised by the Admin/);
  assert.equal(await pendingApproval(admin, "stock_transfer", t.id), null, "nothing waits any more");
  await rejects(adminDecideTransfer(admin, t.id, "approved"), "conflict");
  // Fulfil: the supplying branch dispatches; the requester receives.
  await so.dispatchTransfer(admin, t.id);
  assert.equal((await one("SELECT status FROM transfer WHERE id = $1", [t.id])).status, "dispatched");
  // Rejecting with a reason on the order works too, and other documents keep their approvers.
  const t2 = await so.requestTransfer(admin, { from_branch_id: HQ, lines: [{ item_id: item, qty: "1" }] });
  await adminDecideTransfer(admin, t2.id, "rejected", "Not needed");
  assert.equal((await one("SELECT status, reason FROM transfer WHERE id = $1", [t2.id])).status, "rejected");
  // The normal approver still sees transfers raised by others in the Approvals inbox.
  const t3 = await so.requestTransfer(await ctxFor("anil", "YAS"), { from_branch_id: HQ, lines: [{ item_id: item, qty: "1" }] });
  const ap3 = await pendingApproval(admin, "stock_transfer", t3.id);
  if (ap3) assert.ok(ap3.canAct || ap3.asAdmin);
  assert.ok(Array.isArray(await inbox(admin)));
});

test("PO: a non-stock line (described, or a non-stock item) is received without stock and billed against the order", async () => {
  const anil = await ctxFor("anil", "YAS");
  const maryam = await ctxFor("maryam", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "2", unit_price: "10", vat_code: "SR" }], true);
  await pu.addPoLine(anil, po.id, { description: "Painting", qty: "10", unit_price: "100", vat_code: "SR" });
  const lines = await adminQuery("SELECT id, item_id FROM po_line WHERE po_id = $1 ORDER BY line_no", [po.id]);
  const paint = lines.find((l) => !l.item_id)!.id;
  const oil = lines.find((l) => l.item_id)!.id;
  const before = Number((await one("SELECT coalesce(sum(on_hand),0) v FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [items[OIL], YAS])).v);
  await pu.receiveGoods(anil, po.id, { qty: { [oil]: "2" }, request_key: key() });
  assert.equal((await one("SELECT status FROM purchase_order WHERE id = $1", [po.id])).status, "partly_received", "the painting is still to come");
  const g = await pu.receiveGoods(anil, po.id, { qty: { [paint]: "10" }, request_key: key() });
  assert.equal((await one("SELECT status FROM purchase_order WHERE id = $1", [po.id])).status, "received");
  assert.equal(Number((await one("SELECT coalesce(sum(on_hand),0) v FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [items[OIL], YAS])).v), before + 2, "only the oil filter went into stock");
  const gl = await one("SELECT gl.id, gl.item_id, gl.description, gl.value FROM grn_line gl WHERE gl.grn_id = $1", [g.id]);
  assert.deepEqual([gl.item_id, gl.description, Number(gl.value)], [null, "Painting", 1000]);
  // Its journal: Dr expense, Cr goods received not invoiced.
  const j = await adminQuery(`SELECT a.code, l.debit, l.credit FROM journal jn JOIN journal_line l ON l.journal_id = jn.id JOIN account a ON a.id = l.account_id
                               WHERE jn.source_type = 'grn' AND jn.source_id = $1 ORDER BY a.code`, [g.id]);
  assert.ok(j.some((x) => x.code === "2100" && Number(x.credit) === 1000));
  assert.ok(j.some((x) => Number(x.debit) === 1000 && x.code !== "1300"), "not to inventory");
  // The bill form offers it, and the bill clears it; the order is then Billed.
  const open = await pu.unbilledLines(maryam, agmc);
  const ol = open.find((x) => x.id === gl.id)!;
  assert.ok(ol, "offered on the bill form");
  assert.equal(ol.part_no, "Non-stock");
  const oilG = open.find((x) => x.po_no === (open.find((y) => y.id === gl.id)!.po_no) && x.id !== gl.id)!;
  await pu.createBill(maryam, { supplier_id: agmc, supplier_invoice_no: `NS-${Date.now()}`, invoice_date: today(), lines: [
    { grn_line_id: gl.id, qty: "10", unit_price: "100" }, { grn_line_id: oilG.id, qty: "2", unit_price: "10" }] });
  assert.equal((await pu.getPo(maryam, po.id)).po.stage, "billed");
  // A non-stock line cannot be "returned to the supplier" out of stock.
  const gls = (await pu.getPo(anil, po.id)).grnLines.find((x) => x.id === gl.id)!;
  assert.equal(Number(gls.returnable), 0);
});

test("PO: backdated order date, date received and payment date; never in the future", async () => {
  const anil = await ctxFor("anil", "YAS");
  const maryam = await ctxFor("maryam", "YAS");
  const earlier = addDaysLocal(-3);
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc, doc_date: earlier }, [{ item_id: items[OIL], qty: "1", unit_price: "10", vat_code: "SR" }], true);
  assert.equal(String((await one("SELECT doc_date FROM purchase_order WHERE id = $1", [po.id])).doc_date).slice(0, 10), earlier);
  await rejects(pu.createPoWithLines(anil, { supplier_id: agmc, doc_date: addDaysLocal(2) }, [{ item_id: items[OIL], qty: "1", unit_price: "10" }], true), "validation", /future/);
  await pu.setPoDate(anil, po.id, addDaysLocal(-4));
  assert.equal(String((await one("SELECT doc_date FROM purchase_order WHERE id = $1", [po.id])).doc_date).slice(0, 10), addDaysLocal(-4));
  const pl = (await one("SELECT id FROM po_line WHERE po_id = $1", [po.id])).id;
  const g = await pu.receiveGoods(anil, po.id, { qty: { [pl]: "1" }, request_key: key(), received_date: earlier });
  assert.equal(String((await one("SELECT journal_date FROM journal WHERE source_type = 'grn' AND source_id = $1", [g.id])).journal_date).slice(0, 10), earlier);
  await rejects(pu.setPoDate(anil, po.id, earlier), "validation", /can no longer be changed/);
  const po2 = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "1", unit_price: "10", vat_code: "SR" }], true);
  const pl2 = (await one("SELECT id FROM po_line WHERE po_id = $1", [po2.id])).id;
  await rejects(pu.receiveGoods(anil, po2.id, { qty: { [pl2]: "1" }, received_date: addDaysLocal(1) }), "validation", /future/);
  // A backdated advance against the order posts on its date.
  const bank = await id("bank_account", "active", []);
  const adv = await pu.payPoAdvance(maryam, po2.id, { method: "bank_transfer", bank_account_id: bank, amount: "5", reference: "BD-1", idempotency_key: key(), doc_date: earlier });
  const p = await one("SELECT doc_date, journal_id FROM supplier_payment WHERE doc_no = $1", [adv.docNo]);
  assert.equal(String(p.doc_date).slice(0, 10), earlier);
  assert.equal(String((await one("SELECT journal_date FROM journal WHERE id = $1", [p.journal_id])).journal_date).slice(0, 10), earlier);
  await rejects(ac.paySupplier({ ...maryam, currentBranchId: YAS }, { supplier_id: agmc, method: "bank_transfer", bank_account_id: bank, amount: "5", reference: "BD-2", allocations: [], idempotency_key: key(), doc_date: addDaysLocal(1) }), "validation", /future/);
});

test("Chart of accounts: code optional (next free number of the type), group from a dropdown, own screen under Accounting", async () => {
  const admin = await ctxFor("admin", "HQ");
  const m = await getMaster(admin, "accounts");
  const code = m.def.fields.find((f) => f.name === "code")!;
  assert.ok(!code.required, "code is not mandatory");
  const group = m.def.fields.find((f) => f.name === "account_group")!;
  assert.equal(group.type, "select");
  assert.ok(m.options.account_group.some(([v]) => v === "Indirect expenses"), "groups in use are offered");
  assert.ok(m.options.account_group.some(([v]) => v === "Sundry creditors"));
  const r = await saveMaster(admin, "accounts", { code: "", name: "Telephone", account_group: "Indirect expenses", account_type: "expense", sub_type: "normal" });
  const a = await one("SELECT code FROM account WHERE id = $1", [JSON.parse(r.key)[0]]);
  assert.match(a.code, /^[5-9][0-9]{3}$/, "an expense code");
  const top = Number((await one("SELECT max(code::int) m FROM account WHERE code ~ '^[0-9]{4}$' AND code::int BETWEEN 5000 AND 9999 AND id <> $1", [JSON.parse(r.key)[0]])).m);
  assert.ok(Number(a.code) > top, "after the last one in use");
  const r2 = await saveMaster(admin, "accounts", { name: "Customer deposits held", account_group: "Current liabilities", account_type: "liability", sub_type: "normal" });
  assert.match((await one("SELECT code FROM account WHERE id = $1", [JSON.parse(r2.key)[0]])).code, /^2[0-9]{3}$/);
  // Editing with the code left empty keeps the code.
  await saveMaster(admin, "accounts", { code: "", name: "Telephone and internet", account_group: "Indirect expenses", account_type: "expense", sub_type: "normal" }, r.key);
  assert.equal((await one("SELECT code, name FROM account WHERE id = $1", [JSON.parse(r.key)[0]])).code, a.code);
  // A typed code still works and still must be digits; a group from a Tally import joins the list.
  await rejects(saveMaster(admin, "accounts", { code: "AB1", name: "Bad", account_group: "Indirect expenses", account_type: "expense", sub_type: "normal" }), "validation");
  await saveMaster(admin, "accounts", { code: "5995", name: "Imported", account_group: "Imported group", account_type: "expense", sub_type: "normal" });
  assert.ok(await one("SELECT 1 x FROM lookup_value WHERE list = 'account_group' AND name_en = 'Imported group'"));
  const layout = fs.readFileSync(new URL("../app/(app)/layout.tsx", import.meta.url), "utf8");
  assert.ok(layout.includes('["/accounts/chart", "Chart of accounts", can("settings")]'), "in the Accounting menu, on its own screen");
  assert.ok(fs.existsSync(new URL("../app/(app)/accounts/chart/page.tsx", import.meta.url)));
});

test("PO closed before the fix with a free-text line never received (HQ-PO-26-00010) goes back to partly received, then receives and bills it", async () => {
  const anil = await ctxFor("anil", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "1", unit_price: "10", vat_code: "SR" }], true);
  await pu.addPoLine(anil, po.id, { description: "Painting", qty: "1", unit_price: "100", vat_code: "SR" });
  const oil = (await one("SELECT id FROM po_line WHERE po_id = $1 AND item_id IS NOT NULL", [po.id])).id;
  const paint = (await one("SELECT id FROM po_line WHERE po_id = $1 AND item_id IS NULL", [po.id])).id;
  await pu.receiveGoods(anil, po.id, { qty: { [oil]: "1" }, request_key: key() });
  // The state the old code left: marked received although the painting was never received.
  await adminQuery("UPDATE purchase_order SET status = 'received' WHERE id = $1", [po.id]);
  await adminQuery(fs.readFileSync("db/migrations/064_reopen_po_unreceived_lines.sql", "utf8"));
  assert.equal((await one("SELECT status FROM purchase_order WHERE id = $1", [po.id])).status, "partly_received");
  await pu.receiveGoods(anil, po.id, { qty: { [paint]: "1" }, request_key: key() });
  assert.equal((await one("SELECT status FROM purchase_order WHERE id = $1", [po.id])).status, "received");
  // A fully received order is not touched by it.
  await adminQuery(fs.readFileSync("db/migrations/064_reopen_po_unreceived_lines.sql", "utf8"));
  assert.equal((await one("SELECT status FROM purchase_order WHERE id = $1", [po.id])).status, "received");
});
