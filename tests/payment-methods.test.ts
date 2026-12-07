// Client, 5 Dec: payment methods on the payment record. Card type and last 4 digits on a card payment (to match the
// bank's settlement until the POS terminal is linked), and one payment split over several methods (part cash, part card).
import "./env";
import crypto from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, changeStatus } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { createJobCard } from "./helpers";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { issueToJobLine } from "../lib/services/stock";
import * as ws from "../lib/services/workshop";
import * as bl from "../lib/services/billing";
import * as bm from "../lib/services/billing-more";
import { masters } from "../lib/services/masters";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const key = () => crypto.randomUUID();
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let items: Record<string, string>, svc: Record<string, string>, cust: string, veh: string, YAS: string;

before(async () => {
  await resetTestDb(true);
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  YAS = await branchId("YAS");
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
});
after(async () => { await closePool(); });

let odo = 500000;
/** A job at YAS: brake labour plus the given parts, approved, parts issued, QC passed, Ready. */
async function readyJob(parts: [string, string][], issue = true) {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "test", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  for (const [p, q] of parts) await addEnquiryLine(priya, e.id, { line_type: "part", item_id: items[p], qty: q });
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  odo += 10;
  const j = await createJobCard(priya, e.id, { odometer_in: String(odo) });
  const lines = await adminQuery("SELECT id, line_type, item_id, qty FROM job_line WHERE job_card_id = $1 ORDER BY line_no", [j.id]);
  const anil = await ctxFor("anil", "YAS");
  if (issue) for (const l of lines.filter((x) => x.line_type === "part")) await issueToJobLine(anil, l.id, l.qty);
  else return { jobId: j.id as string, lines };
  await changeStatus(priya, j.id, "in_progress");
  await changeStatus(priya, j.id, "quality_check");
  const codes = (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist'")).map((r) => r.code);
  await ws.recordQc(await ctxFor("khalid", "YAS"), j.id, Object.fromEntries(codes.map((c) => [c, "done"])), {});
  return { jobId: j.id as string, lines };
}


async function openInvoice() {
  const priya = await ctxFor("priya", "YAS");
  const { jobId } = await readyJob([["FLT-OIL-90915", "1"]]);
  const inv = await bl.postInvoice(priya, jobId, key());
  const row = await one("SELECT id, grand_total, paid_amount FROM sales_invoice WHERE id = $1", [inv.id]);
  return { jobId, invoiceId: inv.id as string, total: Number(row.grand_total) };
}
/** What a receipt's journal debited, by posting event. */
const debits = async (receiptIds: string[]) => {
  const out: Record<string, number> = {};
  for (const ev of ["cash_drawer", "card_clearing", "bank", "pdc_received"]) out[ev] = Number((await one(
    `SELECT coalesce(sum(jl.debit), 0) d FROM receipt r JOIN journal_line jl ON jl.journal_id = r.journal_id
      WHERE r.id = ANY($1) AND jl.account_id IN (SELECT account_id FROM account_mapping WHERE event_key = $2)`, [receiptIds, ev])).d);
  return out;
};
const balanced = async () => assert.equal((await adminQuery("SELECT journal_id FROM journal_line GROUP BY journal_id, branch_id HAVING sum(debit) <> sum(credit)")).length, 0);

test("the four methods come from the master, card types from the pick list", async () => {
  const m = await masters(await ctxFor("priya", "YAS"));
  assert.deepEqual(m.paymentMethods.map((p) => p.code).sort(), ["bank_transfer", "card", "cash", "cheque"]);
  assert.ok(m.paymentMethods.every((p) => p.posting_event), "each method names the account it posts to");
  assert.ok(["visa", "mastercard", "amex"].every((c) => m.cardTypes.some((t) => t.code === c)));
});

test("a card payment keeps the card type, last 4 digits and approval code; bad values are refused; without them it works as before", async () => {
  const priya = await ctxFor("priya", "YAS");
  const { invoiceId } = await openInvoice();
  await rejects(bl.recordReceipt(priya, { invoice_id: invoiceId, method: "card", amount: "10", reference: "AP-1", card_last4: "12a4", idempotency_key: key() }), "validation", /4 digits/);
  await rejects(bl.recordReceipt(priya, { invoice_id: invoiceId, method: "card", amount: "10", reference: "AP-1", card_type: "bitcoin", idempotency_key: key() }), "validation", /card type/);
  await rejects(bl.recordReceipt(priya, { invoice_id: invoiceId, method: "card", amount: "10", card_type: "visa", card_last4: "4821", idempotency_key: key() }), "validation", /reference/);
  const r = await bl.recordReceipt(priya, { invoice_id: invoiceId, method: "card", amount: "10.00", reference: "AP-778812", card_type: "visa", card_last4: "4821", idempotency_key: key() });
  const row = await one("SELECT method, reference, card_type, card_last4, split_group FROM receipt WHERE id = $1", [r.id]);
  assert.deepEqual({ ...row }, { method: "card", reference: "AP-778812", card_type: "visa", card_last4: "4821", split_group: null });
  // An older-style card payment (reference only) still posts, with no card details.
  const r2 = await bl.recordReceipt(priya, { invoice_id: invoiceId, method: "card", amount: "5.00", reference: "SLIP-OLD", idempotency_key: key() });
  assert.equal((await one("SELECT card_type FROM receipt WHERE id = $1", [r2.id])).card_type, null);
  // Card details typed on a cash payment are ignored, not stored.
  const r3 = await bl.recordReceipt(priya, { invoice_id: invoiceId, method: "cash", amount: "1.00", card_type: "visa", card_last4: "1111", idempotency_key: key() });
  assert.equal((await one("SELECT card_last4 FROM receipt WHERE id = $1", [r3.id])).card_last4, null);
  // The invoice page and the receipt print show the card.
  const inv = await bl.getInvoice(priya, invoiceId);
  const shown = inv.receipts.find((x) => x.id === r.id)!;
  assert.equal(shown.card_type_name, "Visa"); assert.equal(shown.card_last4, "4821");
  await balanced();
});

test("split payment: part cash, part card settles the invoice; each part is its own receipt posted to its own account", async () => {
  const priya = await ctxFor("priya", "YAS");
  const { invoiceId, total } = await openInvoice();
  const cashBefore = Number((await bm.cashToday(priya)).cash);
  const cash = 100, card = +(total - cash).toFixed(2);
  const s = await bl.recordSplitReceipt(priya, { invoice_id: invoiceId, idempotency_key: key(), parts: [
    { method: "cash", amount: cash.toFixed(2) },
    { method: "card", amount: card.toFixed(2), reference: "AP-5501", card_type: "mastercard", card_last4: "9034" },
  ] });
  assert.equal(s.receipts.length, 2); assert.equal(s.onAccount, "0.00");
  const rows = await adminQuery("SELECT id, method, amount, split_group, card_type FROM receipt WHERE id = ANY($1) ORDER BY doc_no", [s.receipts.map((r) => r.id)]);
  assert.equal(new Set(rows.map((r) => r.split_group)).size, 1, "the parts are tied together"); assert.ok(rows[0].split_group);
  const d = await debits(rows.map((r) => r.id));
  assert.equal(d.cash_drawer, cash); assert.equal(d.card_clearing, card);
  const inv = await one("SELECT grand_total, paid_amount FROM sales_invoice WHERE id = $1", [invoiceId]);
  assert.equal(inv.paid_amount, inv.grand_total, "fully paid");
  assert.equal(Number((await bm.cashToday(priya)).cash), cashBefore + cash, "the drawer expects only the cash part");
  await balanced();
});

test("split payment is all or nothing, says which line is wrong, and the same key does not pay twice", async () => {
  const priya = await ctxFor("priya", "YAS");
  const { invoiceId } = await openInvoice();
  const n0 = Number((await one("SELECT count(*) n FROM receipt")).n);
  await rejects(bl.recordSplitReceipt(priya, { invoice_id: invoiceId, idempotency_key: key(), parts: [
    { method: "cash", amount: "50.00" }, { method: "card", amount: "20.00" } ] }), "validation", /Payment line 2: .*reference/);
  await rejects(bl.recordSplitReceipt(priya, { invoice_id: invoiceId, idempotency_key: key(), parts: [
    { method: "cash", amount: "50.00" }, { method: "cheque", amount: "20.00" } ] }), "validation", /Payment line 2: .*cheque number/);
  await rejects(bl.recordSplitReceipt(priya, { invoice_id: invoiceId, idempotency_key: key(), parts: [{ method: "cash", amount: "50.00" }] }), "validation", /two methods/);
  assert.equal(Number((await one("SELECT count(*) n FROM receipt")).n), n0, "nothing was saved");
  assert.equal(Number((await one("SELECT paid_amount FROM sales_invoice WHERE id = $1", [invoiceId])).paid_amount), 0);
  const k = key();
  const parts = [{ method: "cash", amount: "30.00" }, { method: "cheque", amount: "40.00", cheque_no: "000123", cheque_bank: "ENBD", cheque_date: "2026-12-20" }];
  const a = await bl.recordSplitReceipt(priya, { invoice_id: invoiceId, idempotency_key: k, parts });
  const b = await bl.recordSplitReceipt(priya, { invoice_id: invoiceId, idempotency_key: k, parts });
  assert.deepEqual(b.receipts.map((r) => r.id), a.receipts.map((r) => r.id), "a double press returns the same receipts");
  assert.equal(Number((await one("SELECT paid_amount FROM sales_invoice WHERE id = $1", [invoiceId])).paid_amount), 70);
  assert.equal((await one("SELECT cheque_status FROM receipt WHERE id = $1", [a.receipts[1].id])).cheque_status, "held", "the cheque part waits on hand");
  await balanced();
});

test("split payment over the open amount keeps the rest on the customer's account; a technician cannot take payments", async () => {
  const priya = await ctxFor("priya", "YAS");
  const { invoiceId, total } = await openInvoice();
  const s = await bl.recordSplitReceipt(priya, { invoice_id: invoiceId, idempotency_key: key(), parts: [
    { method: "card", amount: total.toFixed(2), reference: "AP-1", card_type: "visa", card_last4: "0001" }, { method: "cash", amount: "25.00" } ] });
  assert.equal(s.onAccount, "25.00");
  const adv = await one("SELECT amount FROM customer_advance WHERE source_id = $1", [s.receipts[1].id]);
  assert.equal(Number(adv.amount), 25);
  const { invoiceId: inv2 } = await openInvoice();
  await rejects(bl.recordSplitReceipt(await ctxFor("ramesh", "YAS"), { invoice_id: inv2, idempotency_key: key(), parts: [
    { method: "cash", amount: "1.00" }, { method: "cash", amount: "1.00" } ] }), "forbidden");
  await balanced();
});

test("a deposit by card keeps the card details too", async () => {
  const priya = await ctxFor("priya", "YAS");
  const a = await bl.recordAdvance(priya, { customer_id: cust, method: "card", amount: "105.00", reference: "AP-DEP", card_type: "amex", card_last4: "3005", idempotency_key: key() });
  const r = await one("SELECT card_type, card_last4, branch_id FROM receipt WHERE id = $1", [a.id]);
  assert.equal(r.card_type, "amex"); assert.equal(r.card_last4, "3005"); assert.equal(r.branch_id, YAS);
});
