// Client, 5 Dec: "proper PDF generation for all the bills including PO and all the main vouchers; export to PDF is
// mandatory". Every document is made through its real workflow, then exported: a real PDF file comes back with the
// document's number, lines and totals; access is the same as the document's screen; each download is audited.
// Set PDF_OUT=<folder> to keep the files for a look.
import "./env";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { resetTestDb, adminQuery, id, branchId, createJobCard } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { canSee } from "../lib/access";
import { addEnquiryLine, changeStatus } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { issueToJobLine, today } from "../lib/services/stock";
import * as ws from "../lib/services/workshop";
import * as bl from "../lib/services/billing";
import * as bm from "../lib/services/billing-more";
import * as pu from "../lib/services/purchasing";
import * as ac from "../lib/services/accounting";
import * as so from "../lib/services/stock-ops";
import * as ts from "../lib/services/trade-sales";
import { documentPdf, pdfSpec, isPdfKind, PDF_KINDS, type PdfKind } from "../lib/services/pdf-docs";
import { renderPdf, type PdfSpec } from "../lib/pdf/render";
import "../lib/services/workflow-handlers";

const key = () => crypto.randomUUID();
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
const OUT = process.env.PDF_OUT;
const T = today();
let items: Record<string, string>, svc: Record<string, string>, acc: Record<string, string>, YAS: string, cust: string, veh: string, agmc: string, bank: string;
const docs: Partial<Record<PdfKind, string>> = {};

before(async () => {
  await resetTestDb(true);
  items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  acc = Object.fromEntries((await adminQuery("SELECT code, id FROM account")).map((r) => [r.code, r.id]));
  YAS = await branchId("YAS");
  cust = await id("customer", "first_name = $1", ["Fatima"]);
  veh = await id("vehicle", "plate_number = $1", ["77120"]);
  agmc = await id("supplier", "code = $1", ["AGMC"]);
  bank = await id("bank_account", "name = $1", ["Main current account"]);
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
});
after(async () => { await closePool(); });

/** Exports the document and checks it is a real PDF; returns its content and page count. */
async function exportOk(user: string, kind: PdfKind, docId: string) {
  const ctx = await ctxFor(user, "YAS");
  const { bytes, fileName } = await documentPdf(ctx, kind, docId, "http://localhost:3000");
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString("latin1"), "%PDF-", `${kind} is a PDF file`);
  assert.match(fileName, /^[\w.-]+\.pdf$/);
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() >= 1);
  assert.equal(pdf.getPage(0).getWidth().toFixed(0), "595", "A4");
  if (OUT) fs.writeFileSync(path.join(OUT, `${kind}-${fileName}`), bytes);
  const { spec } = await pdfSpec(ctx, kind, docId, "http://localhost:3000");
  return { spec, pages: pdf.getPageCount(), fileName };
}
const flat = (s: PdfSpec) => JSON.stringify([s.title, s.docNo, s.meta, s.parties, s.rows, s.footRows ?? [], s.totals, s.words ?? "", s.notes]);
const rejectsCode = (p: Promise<unknown>, codes: string[]) => assert.rejects(p, (e: unknown) => e instanceof AppError && codes.includes(e.code));

let odo = 410000;
async function readyJob() {
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Brakes noisy", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: items["WPR-24"], qty: "2" });
  const qt = await saveQuotation(priya, e.id, {});
  docs.quotation = qt.id;
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  odo += 10;
  const j = await createJobCard(priya, e.id, { odometer_in: String(odo) });
  docs.job_card = j.id;
  const lines = await adminQuery("SELECT id, line_type, qty FROM job_line WHERE job_card_id = $1 ORDER BY line_no", [j.id]);
  const anil = await ctxFor("anil", "YAS");
  for (const l of lines.filter((x) => x.line_type === "part")) await issueToJobLine(anil, l.id, l.qty);
  await changeStatus(priya, j.id, "in_progress");
  await changeStatus(priya, j.id, "quality_check");
  const codes = (await adminQuery("SELECT code FROM lookup_value WHERE list = 'qc_checklist'")).map((r) => r.code);
  await ws.recordQc(await ctxFor("khalid", "YAS"), j.id, Object.fromEntries(codes.map((c) => [c, "done"])), {});
  return j.id as string;
}

test("every kind of document has a PDF export, and only those kinds", () => {
  assert.deepEqual(Object.keys(PDF_KINDS).sort(), ["credit_note", "delivery_note", "grn", "invoice", "job_card", "journal", "purchase_order", "quotation", "receipt",
    "sales_order", "supplier_bill", "supplier_payment", "supplier_return", "transfer", "voucher"]);
  assert.equal(isPdfKind("invoice"), true);
  assert.equal(isPdfKind("__proto__"), false);
  assert.equal(isPdfKind("toString"), false);
});

test("sales side: quotation, job card, tax invoice, receipt and credit note export to PDF with their numbers, lines and totals", async () => {
  const priya = await ctxFor("priya", "YAS");
  const jobId = await readyJob();
  const inv = await bl.postInvoice(priya, jobId, key());
  docs.invoice = inv.id;
  const i = await one("SELECT doc_no, grand_total, vat_total, invoice_kind FROM sales_invoice WHERE id = $1", [inv.id]);
  const r = await bl.recordReceipt(priya, { invoice_id: inv.id, method: "cash", amount: "50.00", idempotency_key: key() });
  docs.receipt = r.id ?? (await one("SELECT id FROM receipt WHERE customer_id = $1 ORDER BY posted_at DESC LIMIT 1", [cust])).id;
  const line = await one("SELECT id FROM sales_invoice_line WHERE invoice_id = $1 AND item_id IS NOT NULL LIMIT 1", [inv.id]);
  const cn = await bm.createCreditNote(priya, inv.id, { reason: "goods_returned", lines: [{ invoice_line_id: line.id, qty: "1", stock_action: "restock" }] });
  docs.credit_note = cn.id;

  const q = await exportOk("priya", "quotation", docs.quotation!);
  assert.match(flat(q.spec), /Brakes noisy/);
  assert.ok(q.spec.rows.length >= 2);
  const jc = await exportOk("priya", "job_card", jobId);
  assert.equal(jc.spec.docNo, (await one("SELECT doc_no FROM job_card WHERE id = $1", [jobId])).doc_no);

  const ip = await exportOk("priya", "invoice", inv.id);
  assert.equal(ip.spec.docNo, i.doc_no);
  assert.equal(ip.fileName, `${i.doc_no.replace(/[^\w.-]+/g, "_")}.pdf`);
  assert.deepEqual(ip.spec.title, i.invoice_kind === "simplified" ? ["Simplified Tax Invoice", "فاتورة ضريبية مبسطة"] : ["Tax Invoice", "فاتورة ضريبية"]);
  const grand = ip.spec.totals.find((t) => t.label[0] === "Total incl. VAT (AED)")!;
  assert.equal(grand.value, Number(i.grand_total).toLocaleString("en-AE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  assert.match(ip.spec.qr!, new RegExp(`Invoice: ${i.doc_no}`));
  assert.ok(ip.spec.words && /dirham/i.test(ip.spec.words), "amount in words");
  assert.equal(ip.spec.stamp, null, "a posted invoice has no stamp");

  const rp = await exportOk("priya", "receipt", docs.receipt!);
  assert.equal(rp.spec.totals.at(-1)!.value, "50.00");
  assert.match(flat(rp.spec), new RegExp(`Invoice ${i.doc_no}`));

  const cp = await exportOk("priya", "credit_note", cn.id);
  assert.equal(cp.spec.docNo, "Waiting for approval");
  assert.equal(cp.spec.stamp, "Not approved", "a credit note not yet approved is stamped");
  assert.match(flat(cp.spec), new RegExp(i.doc_no));
});

test("trade sale: sales order and delivery note export to PDF", async () => {
  const priya = await ctxFor("priya", "YAS");
  const yousef = await ctxFor("yousef", "YAS");
  const anil = await ctxFor("anil", "YAS");
  const co = (await adminQuery("SELECT id FROM customer WHERE customer_type <> 'individual' AND NOT is_walk_in AND active ORDER BY customer_no LIMIT 1"))[0].id;
  await adminQuery("UPDATE customer SET payment_terms_days = 30, credit_limit = 100000 WHERE id = $1", [co]);
  const o = await ts.createOrder(priya, { customer_id: co, customer_ref: "LPO-PDF-1" });
  await ts.addOrderLine(priya, o.id, { item_id: items["FLT-OIL-90915"], qty: "4" });
  const quote = await exportOk("priya", "sales_order", o.id);
  assert.deepEqual(quote.spec.title, ["Quotation", "عرض سعر"]);
  await ts.confirmOrder(yousef, o.id, {});
  const so1 = await exportOk("priya", "sales_order", o.id);
  assert.deepEqual(so1.spec.title, ["Sales Order", "أمر بيع"]);
  assert.match(flat(so1.spec), /LPO-PDF-1/);
  const lineId = (await ts.getOrder(anil, o.id)).lines[0].id as string;
  const dn = await ts.deliver(anil, o.id, { qty: { [lineId]: "2" }, received_by_name: "Driver Ali" });
  docs.delivery_note = dn.id;
  const d = await exportOk("anil", "delivery_note", dn.id);
  assert.match(flat(d.spec), /Driver Ali/);
  assert.equal(d.spec.rows[0][3], "2");
  assert.equal(d.spec.totals.length, 0, "no prices on a delivery note");
});

test("purchase side: purchase order, goods received, return to supplier, supplier bill and payment voucher export to PDF", async () => {
  const anil = await ctxFor("anil", "YAS");
  const maryam = await ctxFor("maryam", "YAS");
  const po = await pu.createPoWithLines(anil, { supplier_id: agmc, terms: "30 days", note: "Weekly oil" },
    [{ item_id: items["FLT-OIL-90915"], qty: "10", unit_price: "20", vat_code: "SR" }, { item_id: items["WPR-24"], qty: "2", unit_price: "100", vat_code: "SR" }], true);
  docs.purchase_order = po.id;
  const p = await one("SELECT doc_no FROM purchase_order WHERE id = $1", [po.id]);
  const pp = await exportOk("maryam", "purchase_order", po.id);
  assert.equal(pp.spec.docNo, p.doc_no);
  assert.deepEqual(pp.spec.title, ["Purchase Order", "أمر شراء"]);
  assert.equal(pp.spec.rows.length, 2);
  assert.equal(pp.spec.totals.find((t) => t.strong)!.value, "420.00");
  assert.match(flat(pp.spec), /AGMC/);
  assert.match(flat(pp.spec), /30 days/);

  const g = await pu.receiveGoods(anil, po.id, { qty: Object.fromEntries((await adminQuery("SELECT id, qty FROM po_line WHERE po_id = $1", [po.id])).map((l) => [l.id, String(l.qty)])), delivery_note: "DN-7781" });
  docs.grn = g.id;
  const gp = await exportOk("anil", "grn", g.id);
  assert.equal(gp.spec.docNo, g.docNo);
  assert.match(flat(gp.spec), /DN-7781/);
  assert.match(flat(gp.spec), new RegExp(p.doc_no));

  const wl = await one("SELECT gl.id FROM grn_line gl WHERE gl.grn_id = $1 AND gl.item_id = $2", [g.id, items["WPR-24"]]);
  const reason = (await one("SELECT code FROM lookup_value WHERE list = 'supplier_return_reason' AND active ORDER BY sort LIMIT 1")).code;
  const ret = await pu.returnToSupplier(anil, g.id, { reason, note: "Wrong size", qty: { [wl.id]: "1" } });
  docs.supplier_return = ret.id;
  const rp = await exportOk("anil", "supplier_return", ret.id);
  assert.match(flat(rp.spec), /Wrong size/);
  assert.equal(rp.spec.rows.length, 1);

  const ol = await one("SELECT id FROM grn_line WHERE grn_id = $1 AND item_id = $2", [g.id, items["FLT-OIL-90915"]]);
  const bill = await pu.createBill(maryam, { supplier_id: agmc, supplier_invoice_no: "AG-INV-901", invoice_date: T, lines: [{ grn_line_id: ol.id, qty: "10", unit_price: "20" }] });
  docs.supplier_bill = bill.id;
  const bp = await exportOk("maryam", "supplier_bill", bill.id);
  assert.match(flat(bp.spec), /AG-INV-901/);
  assert.equal(bp.spec.totals.find((t) => t.label[0] === "Total incl. VAT (AED)")!.value, "210.00");

  const pay = await ac.paySupplier(maryam, { supplier_id: agmc, method: "bank_transfer", bank_account_id: bank, amount: "250", reference: "TT-55", allocations: [{ kind: "bill", id: bill.id, amount: "210" }], idempotency_key: key() });
  docs.supplier_payment = pay.id;
  const sp = await exportOk("maryam", "supplier_payment", pay.id);
  assert.deepEqual(sp.spec.title, ["Payment Voucher", "سند صرف"]);
  assert.equal(sp.spec.totals.at(-1)!.value, "250.00");
  assert.equal(sp.spec.totals[0].value, "40.00", "the rest kept on account");
  assert.match(flat(sp.spec), /TT-55/);
  assert.ok(sp.spec.words && /two hundred (and )?fifty/i.test(sp.spec.words));
});

test("accounting: manual voucher and journal export to PDF with debits equal to credits", async () => {
  const maryam = await ctxFor("maryam", "YAS");
  const v = await ac.createVoucher(maryam, { voucher_type: "payment", voucher_date: T, narration: "Workshop rent for the month", lines: [{ account_id: acc["5900"], debit: "1000" }, { account_id: acc["1120"], credit: "1000" }] });
  docs.voucher = v.id;
  const vp = await exportOk("maryam", "voucher", v.id);
  assert.match(flat(vp.spec), /Workshop rent/);
  assert.deepEqual(vp.spec.footRows![0].slice(-2), ["1,000.00", "1,000.00"]);
  assert.equal((await one("SELECT voucher_type FROM voucher WHERE id = $1", [v.id])).voucher_type, "payment");
  assert.deepEqual(vp.spec.title, ["Payment Voucher", "سند صرف"]);

  const j = await one("SELECT j.id FROM journal j WHERE j.branch_id = $1 ORDER BY j.posted_at DESC LIMIT 1", [YAS]);
  docs.journal = j.id;
  const jp = await exportOk("maryam", "journal", j.id);
  const [dr, cr] = jp.spec.footRows![0].slice(-2);
  assert.equal(dr, cr, "a journal balances");
});

test("stock transfer exports to PDF", async () => {
  const admin = await ctxFor("admin", "YAS");
  const QUS = await branchId("QUS");
  const t = await so.requestTransfer(admin, { from_branch_id: QUS, note: "Urgent for a job", lines: [{ item_id: items["FLT-OIL-90915"], qty: "2" }] });
  docs.transfer = t.id;
  const tp = await exportOk("admin", "transfer", t.id);
  assert.equal(tp.spec.docNo, (await one("SELECT doc_no FROM transfer WHERE id = $1", [t.id])).doc_no);
  assert.match(flat(tp.spec), /Urgent for a job/);
  assert.equal(tp.spec.rows[0][3], "2");
});

test("access: the same rules as the document's screen; another branch or a role without the screen gets nothing", async () => {
  const priya = await ctxFor("priya", "YAS");
  const omar = await ctxFor("omar", "QUS");
  for (const k of ["voucher", "journal", "supplier_payment"] as PdfKind[]) await rejectsCode(documentPdf(priya, k, docs[k]!), ["forbidden", "not_found"]);
  await rejectsCode(documentPdf(omar, "invoice", docs.invoice!), ["forbidden", "not_found"]);
  await rejectsCode(documentPdf(omar, "receipt", docs.receipt!), ["forbidden", "not_found"]);
  await rejectsCode(documentPdf(await ctxFor("ramesh", "YAS"), "purchase_order", docs.purchase_order!), ["forbidden", "not_found"]);
  await rejectsCode(documentPdf(priya, "invoice", crypto.randomUUID()), ["not_found", "forbidden"]);
  // A user who may open the order but not see purchase costs gets the PDF without prices.
  for (const u of ["anil", "khalid", "yousef"]) {
    const ctx = await ctxFor(u, "YAS");
    try {
      const { spec } = await pdfSpec(ctx, "purchase_order", docs.purchase_order!);
      if (!canSee(ctx, "purchase_cost", YAS)) {
        assert.ok(!spec.columns.some((c) => c.label[0] === "Unit price"), `${u}: no prices`);
        assert.equal(spec.totals.length, 0);
      }
    } catch (e) { assert.ok(e instanceof AppError); }
  }
});

test("each download is written to the audit log with who and which document", async () => {
  const before = Number((await one("SELECT count(*) n FROM audit_log WHERE action = 'pdf_downloaded' AND entity_id = $1", [docs.purchase_order])).n);
  await documentPdf(await ctxFor("maryam", "YAS"), "purchase_order", docs.purchase_order!);
  const rows = await adminQuery("SELECT a.entity, a.changes, u.username FROM audit_log a JOIN app_user u ON u.id = a.user_id WHERE a.action = 'pdf_downloaded' AND a.entity_id = $1 ORDER BY a.at", [docs.purchase_order]);
  assert.equal(rows.length, before + 1);
  assert.equal(rows.at(-1)!.entity, "purchase_order");
  assert.equal(rows.at(-1)!.username, "maryam");
  assert.equal(rows.at(-1)!.changes.kind, "purchase_order");
});

test("print language: English only, Arabic only and both all render; Arabic text and long documents carry over pages", async () => {
  for (const lang of ["en", "ar", "both"]) {
    await adminQuery("UPDATE setting SET value = $1 WHERE key = 'print.language' AND branch_id IS NULL", [JSON.stringify(lang)]);
    const r = await exportOk("priya", "invoice", docs.invoice!);
    assert.equal(r.spec.lang, lang);
    if (lang === "ar") assert.equal(r.spec.words, null, "no English amount in words on an Arabic-only document");
  }
  await adminQuery("UPDATE setting SET value = $1 WHERE key = 'print.language' AND branch_id IS NULL", [JSON.stringify("both")]);
  const { spec } = await pdfSpec(await ctxFor("maryam", "YAS"), "purchase_order", docs.purchase_order!);
  const long: PdfSpec = { ...spec, rows: Array.from({ length: 90 }, (_, k) => [String(k + 1), `P-${k}`, `زيت محرك Engine oil filter with a long description that wraps onto a second line ${k}`, "1", "0", "10.00", "0.00", "10.00", "0.50", "10.50"]) };
  const pdf = await PDFDocument.load(await renderPdf(long));
  assert.ok(pdf.getPageCount() >= 3, "long documents carry over to more pages");
  if (OUT) fs.writeFileSync(path.join(OUT, "long-po.pdf"), await renderPdf(long));
});
