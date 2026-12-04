// Client, 4 Dec: purchase order feedback. The order made like a transfer order, its stages (Pending receipt,
// Pending billing, Billed) and payment status (Unpaid, Paid), advances against the order, paying from the bill,
// the ledger effect of a receipt, On order quantity, and editing a saved voucher.
import "./env";
import crypto from "node:crypto";
import fs from "node:fs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import * as pu from "../lib/services/purchasing";
import * as ac from "../lib/services/accounting";
import { inbox, act } from "../lib/services/workflow";
import { stockList, today } from "../lib/services/stock";
import { itemProfile } from "../lib/services/profile-history";
import { runReport } from "../lib/services/reports";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
const key = () => crypto.randomUUID();
let items: Record<string, string>, acc: Record<string, string>, agmc: string, bank: string;
const OIL = "FLT-OIL-90915";
const T = today();

before(async () => {
  await resetTestDb(true);
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  acc = Object.fromEntries((await adminQuery("SELECT code, id FROM account")).map((r) => [r.code, r.id]));
  agmc = await id("supplier", "code = $1", ["AGMC"]);
  bank = await id("bank_account", "name = $1", ["Main current account"]);
});
after(async () => { await closePool(); });

const stageOf = async (ctx: Awaited<ReturnType<typeof ctxFor>>, poId: string) => (await pu.getPo(ctx, poId)).po as Record<string, unknown>;

test("a new purchase order is made like a transfer order: supplier and every line on one form, saved at once", async () => {
  const anil = await ctxFor("anil", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc, terms: "30 days", note: "Weekly oil" },
    [{ item_id: items[OIL], qty: "10", unit_price: "20", vat_code: "SR" }, { item_id: "", qty: "", unit_price: "" }, { item_id: items["BRK-PAD-0446"] ?? items[OIL], qty: "2", unit_price: "100", vat_code: "SR" }], true);
  assert.equal(po.status, "approved");
  assert.equal(po.lines, 2, "the empty row is ignored");
  const p = await one("SELECT status, net_total, vat_total, grand_total FROM purchase_order WHERE id = $1", [po.id]);
  assert.deepEqual([p.status, Number(p.net_total), Number(p.vat_total), Number(p.grand_total)], ["approved", 400, 20, 420]);
  assert.deepEqual((await adminQuery("SELECT line_no FROM po_line WHERE po_id = $1 ORDER BY line_no", [po.id])).map((r) => r.line_no), [1, 2]);
  assert.equal((await stageOf(anil, po.id)).stage, "pending_receipt");
  // Save as draft keeps it to finish later; with no lines it is the old start (a draft to add lines to).
  assert.equal((await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "1", unit_price: "20" }], false)).status, "draft");
  const bare = await pu.createPoWithLines(anil, { supplier_id: agmc }, [], true);
  assert.deepEqual([bare.status, bare.lines], ["draft", 0]);
  // A half-filled line is refused with its number, and nothing is saved.
  const before = Number((await one("SELECT count(*) n FROM purchase_order")).n);
  await rejects(pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "3", unit_price: "" }], true), "validation", /Line 1: enter the unit price/);
  await rejects(pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "3", unit_price: "5" }, { item_id: "", qty: "2", unit_price: "" }], true), "validation", /Line 2: choose the part/);
  assert.equal(Number((await one("SELECT count(*) n FROM purchase_order")).n), before);
  await rejects(pu.createPoWithLines(await ctxFor("ramesh", "YAS"), { supplier_id: agmc }, [], true), "forbidden");
});

test("stages: Pending receipt, then Pending billing when all is received, then Billed; payment Unpaid, then Paid from the bill", async () => {
  const anil = await ctxFor("anil", "YAS");
  const maryam = await ctxFor("maryam", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "10", unit_price: "20", vat_code: "SR" }], true);
  const pl = (await one("SELECT id FROM po_line WHERE po_id = $1", [po.id])).id;
  assert.ok((await pu.listPos(anil, "pending_receipt")).some((r) => r.id === po.id), "listed under Pending receipt");
  // A part receipt: still pending receipt (the list filter), shown as Partly received.
  await pu.receiveGoods(anil, po.id, { qty: { [pl]: "4" }, request_key: key() });
  assert.equal((await stageOf(anil, po.id)).stage, "partly_received");
  assert.ok((await pu.listPos(anil, "pending_receipt")).some((r) => r.id === po.id));
  const g2 = await pu.receiveGoods(anil, po.id, { qty: { [pl]: "6" }, request_key: key() });
  let s = await stageOf(anil, po.id);
  assert.deepEqual([s.status, s.stage, s.pay_status], ["received", "pending_billing", null], "the stored status is unchanged; the stage says pending billing");
  assert.ok((await pu.listPos(anil, "pending_billing")).some((r) => r.id === po.id));
  assert.ok((await pu.listPos(anil, "received")).some((r) => r.id === po.id), "the old Received filter still works");
  // Item 11, GL impact of the receipt: Dr Inventory, Cr Goods received not invoiced, at the order price before VAT.
  const gj = (await pu.poMoney(maryam, po.id)).journals.find((j) => j.source_type === "grn" && String(j.narration).includes(g2.docNo));
  assert.ok(gj, "the receipt's journal is shown on the order");
  const lines = gj.lines as { code: string; debit: string; credit: string }[];
  assert.deepEqual(lines.map((l) => [l.code, Number(l.debit), Number(l.credit)]), [["1300", 120, 0], ["2100", 0, 120]]);
  // The bill for everything received: Billed, Unpaid.
  const gls = (await adminQuery("SELECT gl.id, gl.qty FROM grn_line gl JOIN grn g ON g.id = gl.grn_id WHERE g.po_id = $1", [po.id]));
  const bill = await pu.createBill(maryam, { supplier_id: agmc, supplier_invoice_no: "AG-PO-1", invoice_date: T, lines: gls.map((g) => ({ grn_line_id: g.id, qty: String(g.qty), unit_price: "20" })) });
  assert.equal(bill.match, "matched");
  s = await stageOf(anil, po.id);
  assert.deepEqual([s.stage, s.pay_status], ["billed", "unpaid"]);
  assert.ok((await pu.listPos(anil, "billed")).some((r) => r.id === po.id));
  const info = await pu.billPayInfo(maryam, bill.id);
  assert.deepEqual([info.payStatus, info.open], ["unpaid", "210.00"]);
  assert.equal((await pu.listBills(maryam)).find((b) => b.id === bill.id)?.pay_status, "unpaid");
  // Paid in part from the bill, then the rest: Partly paid, then Paid.
  await ac.paySupplier(maryam, { supplier_id: agmc, method: "bank_transfer", bank_account_id: bank, amount: "100", reference: "TT-1", allocations: [{ kind: "bill", id: bill.id, amount: "100" }], idempotency_key: key() });
  assert.equal((await stageOf(anil, po.id)).pay_status, "partly_paid");
  await rejects(ac.paySupplier(maryam, { supplier_id: agmc, method: "bank_transfer", bank_account_id: bank, amount: "200", reference: "TT-2", allocations: [{ kind: "bill", id: bill.id, amount: "200" }], idempotency_key: key() }), "validation", /only AED 110.00 is open/);
  await ac.paySupplier(maryam, { supplier_id: agmc, method: "bank_transfer", bank_account_id: bank, amount: "110", reference: "TT-3", allocations: [{ kind: "bill", id: bill.id, amount: "110" }], idempotency_key: key() });
  assert.equal((await stageOf(anil, po.id)).pay_status, "paid");
  const after = await pu.billPayInfo(maryam, bill.id);
  assert.deepEqual([after.payStatus, after.payments.length], ["paid", 2]);
  // The bill's journal is on the order too: Dr Goods received not invoiced, Dr VAT input, Cr Trade payables.
  const bj = (await pu.poMoney(maryam, po.id)).journals.find((j) => j.source_type === "supplier_bill");
  assert.deepEqual((bj.lines as { code: string }[]).map((l) => l.code).sort(), ["2000", "2100", "2210"]);
});

test("an advance to the supplier against the order: on account, named on the order, used against the order's bill", async () => {
  const anil = await ctxFor("anil", "YAS");
  const maryam = await ctxFor("maryam", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "5", unit_price: "20", vat_code: "SR" }], true);
  // The store keeper cannot pay suppliers.
  await rejects(pu.payPoAdvance(anil, po.id, { method: "bank_transfer", bank_account_id: bank, amount: "50", reference: "ADV", idempotency_key: key() }), "forbidden");
  const k = key();
  const adv = await pu.payPoAdvance(maryam, po.id, { method: "bank_transfer", bank_account_id: bank, amount: "60", reference: "ADV-1", idempotency_key: k });
  assert.equal((await pu.payPoAdvance(maryam, po.id, { method: "bank_transfer", bank_account_id: bank, amount: "60", reference: "ADV-1", idempotency_key: k })).duplicate, true, "a resend pays once");
  const pay = await one("SELECT po_id, on_account, amount FROM supplier_payment WHERE id = $1", [adv.id]);
  assert.deepEqual([pay.po_id, Number(pay.on_account), Number(pay.amount)], [po.id, 60, 60]);
  // Ledger: Dr Trade payables (the supplier), Cr the bank.
  const j = (await pu.poMoney(maryam, po.id)).journals.find((x) => x.source_type === "supplier_payment");
  assert.deepEqual((j.lines as { code: string; debit: string }[]).map((l) => [l.code, Number(l.debit) > 0]), [["2000", true], ["1120", false]]);
  assert.match(String(j.narration), /Advance .* against /);
  let s = await stageOf(anil, po.id);
  assert.deepEqual([Number(s.advance_paid), Number(s.advance_left), s.pay_status], [60, 60, null]);
  // Receive, bill: the advance is offered on the bill, marked as this order's, and used against it.
  const pl = (await one("SELECT id FROM po_line WHERE po_id = $1", [po.id])).id;
  await pu.receiveGoods(anil, po.id, { qty: { [pl]: "5" }, request_key: key() });
  const gl = (await one("SELECT gl.id FROM grn_line gl JOIN grn g ON g.id = gl.grn_id WHERE g.po_id = $1", [po.id])).id;
  const bill = await pu.createBill(maryam, { supplier_id: agmc, supplier_invoice_no: "AG-ADV-1", invoice_date: T, lines: [{ grn_line_id: gl, qty: "5", unit_price: "20" }] });
  const info = await pu.billPayInfo(maryam, bill.id);
  assert.equal(info.advances[0].id, adv.id);
  assert.equal(info.advances[0].forThis, true);
  await ac.allocateSupplierCredit(maryam, adv.id, bill.id, "");
  s = await stageOf(anil, po.id);
  assert.deepEqual([s.stage, s.pay_status, Number(s.advance_left)], ["billed", "partly_paid", 0]);
  assert.equal((await pu.billPayInfo(maryam, bill.id)).open, "45.00");
  // No advance against a cancelled order, nor one of another supplier.
  const other = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: items[OIL], qty: "1", unit_price: "20" }], true);
  await pu.cancelPo(await ctxFor("admin", "YAS"), other.id);
  await rejects(pu.payPoAdvance(maryam, other.id, { method: "bank_transfer", bank_account_id: bank, amount: "5", reference: "X", idempotency_key: key() }), "validation", /cancelled/);
  const sup2 = (await one("SELECT id FROM supplier WHERE id <> $1 AND active LIMIT 1", [agmc])).id;
  await rejects(ac.paySupplier(maryam, { supplier_id: sup2, method: "bank_transfer", bank_account_id: bank, amount: "5", reference: "X", allocations: [], idempotency_key: key(), po_id: po.id }), "validation", /not one of this supplier/);
});

test("On order: saved orders not yet received, on Stock by branch, the item profile and the Stock by branch report", async () => {
  const anil = await ctxFor("anil", "YAS");
  const part = items["FLT-AIR-17801"] ?? Object.values(items)[3];
  const pn = (await one("SELECT part_no FROM item WHERE id = $1", [part])).part_no;
  const onOrder = async () => Number((await stockList(anil, pn)).find((r) => r.item_id === part && r.branch_code === "YAS")?.on_order ?? 0);
  const start = await onOrder();
  await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: part, qty: "7", unit_price: "10" }], false); // a draft is not on order
  assert.equal(await onOrder(), start);
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc }, [{ item_id: part, qty: "7", unit_price: "10" }], true);
  const prof = await itemProfile(anil, part);
  assert.equal(Number(prof.stock.find((s) => s.code === "YAS")?.on_order), start + 7);
  assert.ok(prof.onOrder.some((o) => o.id === po.id && Number(o.qty) === 7));
  const rep = await runReport(await ctxFor("yousef", "YAS"), "stock_by_branch", {});
  assert.ok(rep.columns.some((c) => c.key === "on_order"));
  const row = rep.rows.find((r) => r.part_no === pn && r.branch === "YAS");
  assert.equal(Number(row?.on_order), start + 7);
  const pl = (await one("SELECT id FROM po_line WHERE po_id = $1", [po.id])).id;
  await pu.receiveGoods(anil, po.id, { qty: { [pl]: "3" }, request_key: key() });
  if ((await stockList(anil, pn)).some((r) => r.item_id === part && r.branch_code === "YAS")) assert.equal(await onOrder(), start + 4, "a part receipt leaves the rest on order");
});

test("a saved voucher can be edited: a pending one is withdrawn, a posted one is reversed when the correction posts", async () => {
  const maryam = await ctxFor("maryam", "YAS");
  const approve = async (vid: string) => {
    for (const u of ["saeed", "maryam", "admin"]) { const who = await ctxFor(u, "YAS"); const t = (await inbox(who)).find((x) => x.doc_id === vid); if (t) { await act(who, t.task_id, "approved"); return; } }
  };
  const rent = { voucher_type: "journal", voucher_date: T, narration: "Rent accrual", lines: [{ account_id: acc["5400"], debit: "1000" }, { account_id: acc["3900"], credit: "1000" }] };
  // Posted, then edited: the correction replaces it; the old entry is reversed and the old voucher kept, marked amended.
  const v1 = await ac.createVoucher(maryam, rent);
  if (v1.status !== "posted") await approve(v1.id);
  const o1 = await one("SELECT status, doc_no, journal_id FROM voucher WHERE id = $1", [v1.id]);
  assert.equal(o1.status, "posted");
  assert.equal(ac.voucherEditable({ status: "posted" }, null), true);
  const fix = await ac.createVoucher(maryam, { ...rent, narration: "Rent accrual (corrected)", lines: [{ account_id: acc["5400"], debit: "1200" }, { account_id: acc["3900"], credit: "1200" }], amends_id: v1.id });
  const g = await ac.getVoucher(maryam, v1.id);
  if (fix.status !== "posted") {
    assert.equal(g.voucher.status, "posted", "the old voucher stays in the books until the correction is approved");
    assert.equal(g.pendingFix?.id, fix.id);
    await rejects(ac.createVoucher(maryam, { ...rent, amends_id: v1.id }), "validation", /already waiting/);
    await approve(fix.id);
  }
  const o2 = await one("SELECT status, amended_by_id, reversal_journal_id FROM voucher WHERE id = $1", [v1.id]);
  assert.deepEqual([o2.status, o2.amended_by_id], ["amended", fix.id]);
  // Net effect in the ledger: only the corrected 1200 remains.
  const net = await one(`SELECT sum(l.debit - l.credit) n FROM journal_line l JOIN journal j ON j.id = l.journal_id
                          WHERE j.source_type = 'voucher' AND j.source_id IN ($1, $2) AND l.account_id = $3`, [v1.id, fix.id, acc["5400"]]);
  assert.equal(Number(net.n), 1200);
  const fv = await ac.getVoucher(maryam, fix.id);
  assert.equal(fv.amends?.id, v1.id);
  assert.equal((await ac.getVoucher(maryam, v1.id)).amendedBy?.id, fix.id);
  await rejects(ac.createVoucher(maryam, { ...rent, amends_id: v1.id }), "validation", /already been replaced/);
  assert.equal(ac.voucherEditable({ status: "amended", amended_by_id: fix.id }, null), false);
  // Waiting for approval, then edited: withdrawn at once (its approval recalled) and marked amended.
  await adminQuery("UPDATE approval_workflow SET active = true WHERE doc_type = 'voucher'").catch(() => {});
  const pend = await ac.createVoucher(maryam, { ...rent, narration: "Pending one" });
  if (pend.status === "pending_approval") {
    const fix2 = await ac.createVoucher(maryam, { ...rent, narration: "Pending one, corrected", amends_id: pend.id });
    assert.equal((await one("SELECT status FROM voucher WHERE id = $1", [pend.id])).status, "amended");
    assert.equal((await one("SELECT status FROM approval_request WHERE doc_type = 'voucher' AND doc_id = $1", [pend.id])).status, "recalled");
    assert.ok(!(await inbox(await ctxFor("saeed", "YAS"))).some((x) => x.doc_id === pend.id), "no longer in anyone's approvals");
    assert.equal((await one("SELECT amends_id FROM voucher WHERE id = $1", [fix2.id])).amends_id, pend.id);
  }
  // Only someone who can enter vouchers can edit one.
  await rejects(ac.createVoucher(await ctxFor("priya", "YAS"), { ...rent, amends_id: fix.id }), "forbidden");
});

test("the screens carry the client's asks: Home outside the menu, Recent documents, the PO buttons and the voucher Edit", () => {
  const layout = fs.readFileSync("app/(app)/layout.tsx", "utf8");
  assert.equal((layout.match(/className="homebtn/g) ?? []).length, 2, "a Home button in the top bar and in the header of the left-menu layout");
  assert.ok(layout.includes('["/", "Home", true]'), "Home is still in the Workshop menu too");
  assert.equal((layout.match(/<RecentDocs user=/g) ?? []).length, 2);
  assert.ok(layout.includes('["/admin/masters/accounts", "Chart of accounts", can("settings")]'), "Chart of accounts in the Accounting menu (and so in Find a feature)");
  const po = fs.readFileSync("app/(app)/purchasing/[id]/page.tsx", "utf8");
  assert.ok(po.includes('href="#receive">Receive into stock') && po.includes(">Pending receipt</Link>") && po.includes('id="receive"'));
  assert.ok(po.includes("Pay advance to supplier") && po.includes("Ledger effect (GL impact)"));
  const list = fs.readFileSync("app/(app)/purchasing/page.tsx", "utf8");
  assert.ok(list.includes("+ New purchase order") && list.includes("<PoLineRows") && list.includes('value="draft">Create and add lines'), "one new-order card; Create and add lines still makes a draft");
  assert.equal((list.match(/<summary>/g) ?? []).length, 1, "a single New purchase order card, no second way to do the same");
  assert.ok(fs.readFileSync("app/(app)/purchasing/bills/[id]/page.tsx", "utf8").includes("Pay this bill"));
  assert.ok(fs.readFileSync("app/(app)/accounts/vouchers/[id]/page.tsx", "utf8").includes("/accounts/vouchers/new?edit="));
});
