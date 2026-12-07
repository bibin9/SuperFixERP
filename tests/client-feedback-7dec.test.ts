// Client, 7 Dec: a purchase order of non-stock lines only, the Chart of accounts taking the Type from the Group,
// merging duplicate customers (with their ledger balance), the profile link after saving, advances paid from any Bank
// or Cash ledger, the receiving location on the purchase entry screen, Related transactions on the item profile,
// the two add-on reports, sorting and the Open / Closed filter on reports, the vendor profile, and quoted parts
// shown as Back ordered at their branch.
import "./env";
import crypto from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId, createJobCard } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import * as pu from "../lib/services/purchasing";
import * as ac from "../lib/services/accounting";
import { saveMaster, groupNatures } from "../lib/services/master-forms";
import { mergeCustomers, findCustomerForMerge, mergePreview } from "../lib/services/customers";
import { withParty } from "../lib/services/party-link";
import { itemProfile, relatedTransactions, sortRows, supplierProfile } from "../lib/services/profile-history";
import { runReport, isClosedStatus } from "../lib/services/reports";
import { stockList } from "../lib/services/stock";
import { addEnquiryLine } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { saveQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { createQuotation } from "../lib/services/quote-flow";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
const key = () => crypto.randomUUID();
let agmc: string, yas: string, qus: string, oil: string;

before(async () => {
  await resetTestDb(true);
  agmc = await id("supplier", "code = $1", ["AGMC"]);
  yas = await branchId("YAS"); qus = await branchId("QUS");
  oil = await id("item", "part_no = $1", ["FLT-OIL-90915"]);
});
after(async () => { await closePool(); });

test("a purchase order with only non-stock lines (described, no part) is saved and can be received", async () => {
  const anil = await ctxFor("anil", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: "", description: "Painting", qty: "1", unit_price: "500", vat_code: "SR" }, { description: "Towing", qty: "2", unit_price: "75", vat_code: "SR" }], true);
  assert.equal(po.status, "approved");
  assert.equal(po.lines, 2);
  const lines = await adminQuery("SELECT id, item_id, description, qty FROM po_line WHERE po_id = $1 ORDER BY line_no", [po.id]);
  assert.deepEqual(lines.map((l) => [l.item_id, l.description]), [[null, "Painting"], [null, "Towing"]]);
  const p = await one("SELECT net_total FROM purchase_order WHERE id = $1", [po.id]);
  assert.equal(Number(p.net_total), 650);
  // Mixed with a stock part works too; a line with neither a part nor a description is refused.
  const mixed = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: oil, qty: "1", unit_price: "20" }, { description: "Labour", qty: "1", unit_price: "50" }], true);
  assert.equal(mixed.lines, 2);
  await rejects(pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: "", description: "", qty: "1", unit_price: "5" }], true), "validation", /describe what is bought/);
  // Received in full: the order moves on.
  await pu.receiveGoods(anil, po.id, { qty: Object.fromEntries(lines.map((l) => [l.id, String(l.qty)])), request_key: key() });
  assert.equal((await one("SELECT status FROM purchase_order WHERE id = $1", [po.id])).status, "received");
});

test("the purchase entry screen's location: the order is saved at the branch chosen, if the user may buy there", async () => {
  const anil = await ctxFor("anil", "YAS");
  const here = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: oil, qty: "1", unit_price: "20" }], true);
  assert.equal((await one("SELECT branch_id FROM purchase_order WHERE id = $1", [here.id])).branch_id, yas, "no location: the current branch");
  const admin = await ctxFor("admin", "YAS");
  const there = await pu.createPoWithLines(admin, { supplier_id: agmc, branch_id: qus }, [{ item_id: oil, qty: "1", unit_price: "20" }], true);
  assert.equal((await one("SELECT branch_id FROM purchase_order WHERE id = $1", [there.id])).branch_id, qus);
  await rejects(pu.createPoWithLines(anil, { supplier_id: agmc, branch_id: qus }, [{ item_id: oil, qty: "1", unit_price: "20" }], true), "forbidden");
});

test("Chart of accounts: the Type and Sub-type follow the Group when left empty; a chosen Type is kept", async () => {
  const maryam = await ctxFor("maryam", "YAS");
  const admin = await ctxFor("admin", "YAS");
  const nat = await groupNatures(admin);
  assert.deepEqual(nat["Bank accounts"], { type: "asset", sub: "bank" });
  assert.equal(nat["Sundry creditors"]?.type, "liability");
  const r = await saveMaster(admin, "accounts", { name: "Emirates NBD savings", account_group: "Bank accounts", account_type: "", sub_type: "", active: "true" });
  const a = await one("SELECT account_type, sub_type, code FROM account WHERE id = ($1::jsonb->>0)::uuid", [r.key]);
  assert.deepEqual([a.account_type, a.sub_type], ["asset", "bank"]);
  assert.match(a.code, /^1/, "the code follows the type");
  const e = await saveMaster(admin, "accounts", { name: "Staff welfare", account_group: "Indirect expenses", account_type: "", sub_type: "", active: "true" });
  assert.equal((await one("SELECT account_type FROM account WHERE id = ($1::jsonb->>0)::uuid", [e.key])).account_type, "expense");
  const k = await saveMaster(admin, "accounts", { name: "Odd one", account_group: "Bank accounts", account_type: "expense", sub_type: "normal", active: "true" });
  assert.equal((await one("SELECT account_type FROM account WHERE id = ($1::jsonb->>0)::uuid", [k.key])).account_type, "expense", "a chosen type is never overwritten");
});

test("customer merge: Admin only, with a reason; documents, vehicles and the ledger balance move; the duplicate is closed", async () => {
  const admin = await ctxFor("admin", "YAS");
  const priya = await ctxFor("priya", "YAS");
  const keep = await id("customer", "first_name = $1", ["Fatima"]);
  const dup = (await one("INSERT INTO customer (customer_type, title, first_name, last_name, country_code, mobile, customer_no) VALUES ('individual','Ms','Fatima','Dup','AE','+971501110099','C-DUP-1') RETURNING id")).id;
  const veh = (await one("SELECT id FROM vehicle WHERE plate_number = '77120'")).id;
  await adminQuery("INSERT INTO vehicle_customer (vehicle_id, customer_id, relation) VALUES ($1, $2, 'driver') ON CONFLICT DO NOTHING", [veh, dup]);
  // An opening balance on the duplicate: Dr receivables 300.
  const recv = (await one("SELECT id FROM account WHERE sub_type = 'receivable' ORDER BY code LIMIT 1")).id;
  const eq = (await one("SELECT id FROM account WHERE account_type = 'equity' ORDER BY code LIMIT 1")).id;
  const j = (await one("INSERT INTO journal (branch_id, doc_no, journal_date, source_type, narration) VALUES ($1, 'T-MERGE-1', (now() AT TIME ZONE 'Asia/Dubai')::date, 'test', 'opening') RETURNING id", [yas])).id;
  await adminQuery("INSERT INTO journal_line (journal_id, branch_id, account_id, debit, credit, customer_id) VALUES ($1,$2,$3,300,0,$4),($1,$2,$5,0,300,NULL)", [j, yas, recv, dup, eq]);
  const before = Number((await one("SELECT coalesce(sum(debit - credit),0) n FROM journal_line WHERE customer_id = $1", [keep])).n);

  await rejects(mergeCustomers(priya, dup, keep, "same person"), "forbidden");
  await rejects(mergeCustomers(admin, dup, keep, ""), "validation");
  assert.equal((await findCustomerForMerge(admin, "c-dup-1", keep)).id, dup, "found by customer no., any case");
  const pv = await mergePreview(admin, dup, keep);
  assert.equal(pv.from.id, dup);
  const r = await mergeCustomers(admin, dup, keep, "Same person, two records");
  assert.equal(r.journals.length, 1);
  const c = await one("SELECT active, merged_into FROM customer WHERE id = $1", [dup]);
  assert.deepEqual([c.active, c.merged_into], [false, keep]);
  assert.equal(Number((await one("SELECT count(*) n FROM vehicle_customer WHERE customer_id = $1", [dup])).n), 0);
  assert.equal(Number((await one("SELECT coalesce(sum(debit - credit),0) n FROM journal_line WHERE customer_id = $1", [dup])).n), 0, "the duplicate's balance is nil");
  assert.equal(Number((await one("SELECT coalesce(sum(debit - credit),0) n FROM journal_line WHERE customer_id = $1", [keep])).n), before + 300, "the balance moved to the customer kept");
  await rejects(mergeCustomers(admin, dup, keep, "again"), "validation", /already merged/);
});

test("after saving, the message links the customer, vendor or item profile", async () => {
  const anil = await ctxFor("anil", "YAS");
  const cust = await id("customer", "first_name = $1", ["Fatima"]);
  assert.equal(await withParty(anil, "/billing?ok=Saved", { customer: cust }), `/billing?ok=Saved&cust=${cust}`);
  assert.equal(await withParty(anil, "/purchasing/x#pay", { supplier: agmc }), `/purchasing/x?supp=${agmc}#pay`);
  assert.equal(await withParty(anil, "/stock", { item: oil }), `/stock?item=${oil}`);
  assert.equal(await withParty(anil, "/stock?ok=1", {}), "/stock?ok=1", "nothing to link: unchanged");
  assert.equal(await withParty(anil, "/x?ok=1", { invoice: crypto.randomUUID() }), "/x?ok=1", "an unknown document never fails the save");
});

test("an advance against a purchase order can be paid from any ledger under Bank accounts or Cash-in-hand", async () => {
  const maryam = await ctxFor("maryam", "YAS");
  const anil = await ctxFor("anil", "YAS");
  const admin = await ctxFor("admin", "YAS");
  const bankLedger = await saveMaster(admin, "accounts", { name: "ADCB current", account_group: "Bank accounts", account_type: "", sub_type: "", active: "true" });
  const ledgerId = (await one("SELECT id FROM account WHERE id = ($1::jsonb->>0)::uuid", [bankLedger.key])).id;
  const ledgers = await ac.cashBankLedgers(maryam);
  assert.ok(ledgers.some((l) => l.id === ledgerId), "the new bank ledger is offered");
  assert.ok(ledgers.some((l) => l.sub_type === "cash" || l.account_group === "Cash-in-hand"), "cash ledgers are offered too");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: oil, qty: "10", unit_price: "20" }], true);
  const pay = await pu.payPoAdvance(maryam, po.id, { method: "bank_transfer", amount: "100", reference: "TT-1", idempotency_key: key(), paid_from_account_id: ledgerId });
  const sp = await one("SELECT paid_from_account_id FROM supplier_payment WHERE id = $1", [pay.id]);
  assert.equal(sp.paid_from_account_id, ledgerId);
  const cr = await one(`SELECT sum(l.credit) c FROM journal j JOIN journal_line l ON l.journal_id = j.id WHERE j.source_id = $1 AND l.account_id = $2`, [pay.id, ledgerId]);
  assert.equal(Number(cr.c), 100, "the chosen ledger is credited");
  const expense = (await one("SELECT id FROM account WHERE account_type = 'expense' ORDER BY code LIMIT 1")).id;
  await rejects(pu.payPoAdvance(maryam, po.id, { method: "cash", amount: "5", idempotency_key: key(), paid_from_account_id: expense }), "validation", /Bank accounts or Cash-in-hand/);
});

test("item profile: Related transactions puts every movement and document in one list, filterable and sortable", async () => {
  const anil = await ctxFor("anil", "YAS");
  const prof = await itemProfile(anil, oil);
  const rows = relatedTransactions({ moves: prof.moves, docs: prof.docs }, (s) => s);
  assert.ok(rows.length > 0);
  assert.ok(rows.some((r) => /^Inward|^Outward/.test(r.kind)), "stock movements are in the list");
  const sorted = sortRows(rows, "date", "asc", ["date"]);
  for (let i = 1; i < sorted.length; i++) assert.ok(String(sorted[i - 1].date ?? "") <= String(sorted[i].date ?? "") || sorted[i].date == null);
  // sortRows: numbers as numbers, empty values last, unknown keys leave the order alone.
  const n = sortRows([{ a: "10" }, { a: "9" }, { a: "" }], "a", "desc", ["a"], ["a"]);
  assert.deepEqual(n.map((r) => r.a), ["10", "9", ""]);
  const same = [{ a: 2 }, { a: 1 }];
  assert.equal(sortRows(same, "zzz", "asc", ["a"]), same);
});

test("reports: Total stock across all branches and Average cost; sorting by any column; Open / Closed filter", async () => {
  const saeed = await ctxFor("saeed", "YAS");
  const all = await runReport(saeed, "stock_all_branches", { branches: [yas, qus] });
  const row = all.rows.find((r) => r.part_no === "FLT-OIL-90915");
  assert.ok(row, "the oil filter is listed");
  const sb = await runReport(saeed, "stock_by_branch", { branches: [yas, qus] });
  const perBranch = sb.rows.filter((r) => r.part_no === "FLT-OIL-90915").reduce((s, r) => s + Number(r.on_hand), 0);
  assert.equal(Number(row!.on_hand), perBranch, "the total is the sum of the branches");
  const avg = await runReport(saeed, "average_cost", { branches: [yas, qus] });
  assert.ok(avg.rows.some((r) => r.part_no === "FLT-OIL-90915"));
  // Sorting on any column, both ways, numbers as numbers.
  const up = await runReport(saeed, "stock_all_branches", { branches: [yas, qus], sort: "on_hand", dir: "asc" });
  const vals = up.rows.map((r) => Number(r.on_hand));
  assert.deepEqual(vals, [...vals].sort((a, b) => a - b));
  assert.equal(up.sort, "on_hand");
  const down = await runReport(saeed, "stock_all_branches", { branches: [yas, qus], sort: "part_no", dir: "desc" });
  const names = down.rows.map((r) => String(r.part_no));
  assert.deepEqual(names, [...names].sort().reverse());
  assert.equal((await runReport(saeed, "stock_all_branches", { sort: "not_a_column" })).sort, "", "an unknown column is ignored");
  // Open / Closed on a report with a status: Open shows every pending status, Closed the finished ones.
  const admin = await ctxFor("admin", "YAS");
  const jl = await runReport(admin, "job_list", { branches: [yas, qus], from: "2020-01-01", to: "2030-12-31" });
  assert.equal(jl.statusFilter, true);
  const open = await runReport(admin, "job_list", { branches: [yas, qus], from: "2020-01-01", to: "2030-12-31", oc: "open" });
  const closed = await runReport(admin, "job_list", { branches: [yas, qus], from: "2020-01-01", to: "2030-12-31", oc: "closed" });
  assert.equal(open.rows.length + closed.rows.length, jl.rows.length);
  assert.ok(open.rows.every((r) => !isClosedStatus(r.status)));
  assert.ok(closed.rows.every((r) => isClosedStatus(r.status)));
  assert.equal((await runReport(saeed, "stock_by_branch", {})).statusFilter, false, "no status column: no filter");
  assert.equal((await runReport(admin, "delays", { branches: [yas] })).statusFilter, false, "a delay reason is not a status");
});

test("vendor profile: finance, every transaction and the items purchased with part numbers and values", async () => {
  const anil = await ctxFor("anil", "YAS");
  const maryam = await ctxFor("maryam", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: oil, qty: "5", unit_price: "20", vat_code: "SR" }], true);
  const pl = (await one("SELECT id FROM po_line WHERE po_id = $1", [po.id])).id;
  await pu.receiveGoods(anil, po.id, { qty: { [pl]: "5" }, request_key: key() });
  const p = await supplierProfile(maryam, agmc);
  assert.equal(p.supplier.id, agmc);
  assert.ok(p.tx.some((t) => t.kind === "Purchase order" && t.doc_no === (po as { doc_no?: string }).doc_no || t.kind === "Purchase order"));
  assert.ok(p.tx.some((t) => t.kind === "Goods received"));
  const it = p.items.find((i) => i.part_no === "FLT-OIL-90915");
  assert.ok(it, "the oil filter is among the items purchased");
  assert.ok(Number(it!.qty) >= 5);
  assert.ok(p.finance, "finance figures are given");
  await rejects(supplierProfile(await ctxFor("ramesh", "YAS"), agmc), "forbidden");
});

test("a quoted part with no stock shows as Back ordered at its branch once the quotation is approved (stock list, item profile, reports)", async () => {
  const priya = await ctxFor("priya", "YAS");
  const anil = await ctxFor("anil", "YAS");
  const item = (await one("INSERT INTO item (part_no, description, list_price, vat_code, item_type, category) VALUES ('BO-7DEC', 'Alternator 7 Dec', 900, 'SR', 'stock', 'parts') RETURNING id")).id;
  const cust = await id("customer", "first_name = $1", ["Fatima"]);
  const veh = await id("vehicle", "plate_number = $1", ["77120"]);
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-08T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Battery light", source: "walk_in" });
  await createQuotation(priya, e.id);
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: item, qty: "2" });
  const q = await saveQuotation(priya, e.id, {});
  const bo = async () => Number((await stockList(anil, "BO-7DEC")).find((r) => r.branch_code === "YAS")?.back_ordered ?? 0);
  assert.equal(await bo(), 0, "client's answer, 7 Dec: a quotation only saved is not back ordered yet");
  assert.equal(Number((await one("SELECT count(*) n FROM stock_commitment WHERE item_id = $1", [item])).n), 0, "nothing is booked before approval");
  const ls = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [q.id]);
  await recordDecisionsByStaff(priya, q.id, Object.fromEntries(ls.map((l) => [l.id, "approved"])), "in_person", null);
  await createJobCard(priya, e.id, { odometer_in: "100000" });
  assert.equal(await bo(), 2, "once approved, Stock by branch shows 2 back ordered at YAS");
  const prof = await itemProfile(anil, item);
  assert.equal(Number(prof.stock.find((s) => s.code === "YAS")?.back_ordered), 2, "and so does the item profile");
  const saeed = await ctxFor("saeed", "YAS");
  const rep = await runReport(saeed, "stock_by_branch", { branches: [yas] });
  assert.equal(Number(rep.rows.find((r) => r.part_no === "BO-7DEC")?.back_ordered), 2, "the Stock by branch report lists it although nothing is on hand");
  const allRep = await runReport(saeed, "stock_all_branches", { branches: [yas, qus] });
  assert.equal(Number(allRep.rows.find((r) => r.part_no === "BO-7DEC")?.back_ordered), 2);
  // A confirmed trade sales order beyond the free stock is back ordered too.
  const ts = await import("../lib/services/trade-sales");
  const yousef = await ctxFor("yousef", "YAS");
  const trade = (await one("SELECT id FROM customer WHERE customer_type <> 'individual' AND NOT is_walk_in AND active ORDER BY customer_no LIMIT 1")).id;
  await adminQuery("UPDATE customer SET payment_terms_days = 30, credit_limit = 100000 WHERE id = $1", [trade]);
  const o = await ts.createOrder(priya, { customer_id: trade });
  await ts.addOrderLine(priya, o.id, { item_id: item, qty: "3" });
  assert.equal(await bo(), 2, "a trade quotation not yet confirmed is not counted");
  await ts.confirmOrder(yousef, o.id, {});
  assert.equal(await bo(), 5, "a confirmed (approved) trade order beyond free stock is back ordered");
  await ts.cancelOrder(yousef, o.id);
  assert.equal(await bo(), 2, "a cancelled order drops out");
});

test("customer merge with real history: job cards, invoices and receipts follow the customer kept", async () => {
  const admin = await ctxFor("admin", "YAS");
  const from = (await one(`SELECT c.id FROM customer c WHERE NOT c.is_walk_in AND c.active AND c.merged_into IS NULL
      AND EXISTS (SELECT 1 FROM job_card j WHERE j.customer_id = c.id) ORDER BY (SELECT count(*) FROM sales_invoice s WHERE s.customer_id = c.id) DESC LIMIT 1`)).id;
  const into = (await one("SELECT id FROM customer WHERE NOT is_walk_in AND active AND merged_into IS NULL AND id <> $1 ORDER BY customer_no LIMIT 1", [from])).id;
  const count = async (t: string, cid: string) => Number((await one(`SELECT count(*) n FROM ${t} WHERE customer_id = $1`, [cid])).n);
  const jobs = await count("job_card", from), inv = await count("sales_invoice", from), rec = await count("receipt", from);
  const jobsInto = await count("job_card", into), invInto = await count("sales_invoice", into);
  const balFrom = Number((await one("SELECT coalesce(sum(debit - credit),0) n FROM journal_line WHERE customer_id = $1", [from])).n);
  const balInto = Number((await one("SELECT coalesce(sum(debit - credit),0) n FROM journal_line WHERE customer_id = $1", [into])).n);
  assert.ok(jobs > 0);
  await mergeCustomers(admin, from, into, "Duplicate record");
  assert.equal(await count("job_card", from), 0);
  assert.equal(await count("job_card", into), jobsInto + jobs);
  assert.equal(await count("sales_invoice", into), invInto + inv);
  assert.equal(await count("receipt", from), 0, `the ${rec} receipt(s) moved`);
  const after = Number((await one("SELECT coalesce(sum(debit - credit),0) n FROM journal_line WHERE customer_id = $1", [into])).n);
  assert.equal(after.toFixed(2), (balInto + balFrom).toFixed(2), "the kept customer carries both balances");
});

test("money collected can go into any Bank or Cash ledger; left empty it posts to the usual account as before", async () => {
  const bl = await import("../lib/services/billing");
  const bm = await import("../lib/services/billing-more");
  const priya = await ctxFor("priya", "YAS");
  const cust = (await one("SELECT id FROM customer WHERE active AND NOT is_walk_in AND merged_into IS NULL ORDER BY customer_no LIMIT 1")).id as string;
  const acct = async (code: string) => (await one("SELECT id FROM account WHERE code = $1", [code])).id as string;
  const petty = await acct("1105"), drawer = (await one("SELECT account_id FROM account_mapping WHERE event_key = 'cash_drawer'")).account_id as string;
  const bankUsual = (await one("SELECT account_id FROM account_mapping WHERE event_key = 'bank'")).account_id as string;
  const otherBank = (await one("SELECT id FROM account WHERE active AND account_group = 'Bank accounts' AND id <> $1 AND id NOT IN (SELECT account_id FROM account_mapping WHERE event_key IN ('card_clearing','pdc_received')) ORDER BY code LIMIT 1", [bankUsual])).id as string;
  const debitOf = async (rid: string) => (await adminQuery("SELECT l.account_id, l.debit FROM receipt r JOIN journal_line l ON l.journal_id = r.journal_id WHERE r.id = $1 AND l.debit > 0", [rid]));
  const before = Number((await bm.cashToday(priya)).cash);
  // A cash advance into Petty cash: debits Petty cash, and is not counted in the cashier's drawer.
  const a1 = await bl.recordAdvance(priya, { customer_id: cust, method: "cash", amount: "100", idempotency_key: key(), into_account_id: petty });
  assert.deepEqual((await debitOf(a1.id)).map((l) => [l.account_id, Number(l.debit)]), [[petty, 100]]);
  assert.equal((await one("SELECT into_account_id FROM receipt WHERE id = $1", [a1.id])).into_account_id, petty);
  assert.equal(Number((await bm.cashToday(priya)).cash), before, "not in the drawer");
  // Left empty, or the usual account chosen: exactly as before (the drawer, counted in the closing).
  const a2 = await bl.recordAdvance(priya, { customer_id: cust, method: "cash", amount: "50", idempotency_key: key() });
  assert.deepEqual((await debitOf(a2.id)).map((l) => l.account_id), [drawer]);
  const a3 = await bl.recordAdvance(priya, { customer_id: cust, method: "cash", amount: "25", idempotency_key: key(), into_account_id: drawer });
  assert.equal((await one("SELECT into_account_id FROM receipt WHERE id = $1", [a3.id])).into_account_id, null);
  assert.equal(Number((await bm.cashToday(priya)).cash), before + 75);
  // A bank transfer into another bank ledger.
  if (otherBank) {
    const a4 = await bl.recordAdvance(priya, { customer_id: cust, method: "bank_transfer", amount: "300", reference: "TT-9", idempotency_key: key(), into_account_id: otherBank });
    assert.deepEqual((await debitOf(a4.id)).map((l) => l.account_id), [otherBank]);
  }
  // Refused: a card payment with a ledger, and a ledger outside the Bank and Cash groups.
  await rejects(bl.recordAdvance(priya, { customer_id: cust, method: "card", amount: "10", reference: "A1", idempotency_key: key(), into_account_id: petty }), "validation", /cash or bank transfer/);
  const expense = (await one("SELECT id FROM account WHERE account_type = 'expense' ORDER BY code LIMIT 1")).id;
  await rejects(bl.recordAdvance(priya, { customer_id: cust, method: "cash", amount: "10", idempotency_key: key(), into_account_id: expense }), "validation", /Bank accounts or Cash-in-hand/);
  const cardClearing = (await one("SELECT account_id FROM account_mapping WHERE event_key = 'card_clearing'")).account_id;
  await rejects(bl.recordAdvance(priya, { customer_id: cust, method: "bank_transfer", amount: "10", reference: "X", idempotency_key: key(), into_account_id: cardClearing }), "validation", /not card clearing/);
  // A counter sale paid now, and a later receipt on the same invoice, both into chosen ledgers.
  await adminQuery("UPDATE customer SET payment_terms_days = 30, credit_limit = 100000 WHERE id = $1", [cust]);
  const sale = await bm.postCounterSale(priya, { customer_id: cust, lines: [{ item_id: oil, qty: "1" }], payment: { method: "cash", amount: "1.00", idempotency_key: "", into_account_id: petty }, idempotency_key: key() });
  const r1 = (await one("SELECT r.id FROM receipt r JOIN receipt_allocation a ON a.receipt_id = r.id WHERE a.invoice_id = $1", [sale.id])).id;
  assert.deepEqual((await debitOf(r1)).map((l) => l.account_id), [petty]);
  const r = await bl.recordReceipt(priya, { invoice_id: sale.id, method: "bank_transfer", amount: "2.00", reference: "TT-10", idempotency_key: key(), into_account_id: otherBank });
  assert.deepEqual((await debitOf(r.id)).map((l) => l.account_id), [otherBank]);
});
