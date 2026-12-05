import { Ctx, assertCan, can, canSee } from "../access";
import { withTx, withBranchSystemTx } from "../db";
import { forbidden, notFound } from "../errors";
import { D, fmtAED } from "../money";
import { PT } from "../print-text";
import { renderPdf, type Bi, type PdfSpec } from "../pdf/render";
import { audit } from "./audit";
import { getInvoice } from "./billing";
import { amountInWords, getCreditNote } from "./billing-more";
import { displayName } from "./customers";
import { getPo, getBill, PO_STAGE_LABEL, PAY_STATUS_LABEL } from "./purchasing";
import { getVoucher, VOUCHER_TYPES } from "./accounting";
import { getJournal } from "./financials";
import { getTransfer } from "./stock-ops";
import { getOrder, deliveryNotePrint } from "./trade-sales";
import { setupIn, quotationPrint, receiptPrint, jobCardPrint, invoicePrintSetup, type PrintSetup } from "./print";

/**
 * Export to PDF (client, 5 Dec: mandatory for every bill, the purchase order and the main vouchers). Each document is
 * read through the same service as its screen, so the same access rules and hidden fields apply; the PDF is then
 * drawn by lib/pdf/render.ts. Every download is written to the audit log.
 */
export const PDF_KINDS = {
  invoice: "Tax invoice",
  credit_note: "Credit note",
  quotation: "Quotation",
  receipt: "Receipt voucher",
  job_card: "Job card",
  sales_order: "Sales order",
  delivery_note: "Delivery note",
  purchase_order: "Purchase order",
  grn: "Goods received note",
  supplier_return: "Return to supplier",
  supplier_bill: "Supplier bill",
  supplier_payment: "Payment voucher",
  voucher: "Voucher",
  journal: "Journal voucher",
  transfer: "Stock transfer",
} as const;
export type PdfKind = keyof typeof PDF_KINDS;
export const isPdfKind = (k: string): k is PdfKind => Object.prototype.hasOwnProperty.call(PDF_KINDS, k);

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const L = {
  purchaseOrder: ["Purchase Order", "أمر شراء"], supplierBill: ["Purchase Invoice (Supplier Bill)", "فاتورة مشتريات"],
  grn: ["Goods Received Note", "إشعار استلام بضاعة"], supplierReturn: ["Goods Return to Supplier", "إشعار إرجاع بضاعة للمورد"],
  paymentVoucher: ["Payment Voucher", "سند صرف"], journalVoucher: ["Journal Voucher", "قيد يومية"], transfer: ["Stock Transfer", "تحويل مخزون"],
  salesOrder: ["Sales Order", "أمر بيع"], tradeQuote: ["Quotation", "عرض سعر"],
  supplier: ["Supplier", "المورد"], branch: ["Branch", "الفرع"], from: ["From branch", "من فرع"], to: ["To branch", "إلى فرع"],
  status: ["Status", "الحالة"], orderDate: ["Order date", "تاريخ الطلب"], deliveryDate: ["Delivery date", "تاريخ التوريد"], terms: ["Terms", "الشروط"],
  note: ["Note", "ملاحظة"], narration: ["Narration", "البيان"], account: ["Account", "الحساب"], party: ["Party", "الطرف"],
  debit: ["Debit", "مدين"], credit: ["Credit", "دائن"], net: ["Net", "الصافي"], supplierInvoice: ["Supplier invoice no.", "رقم فاتورة المورد"],
  importDecl: ["Import declaration no.", "رقم البيان الجمركي"], expense: ["Expense", "المصروف"], received: ["Received", "المستلم"],
  deliveryNoteNo: ["Supplier delivery note", "إشعار تسليم المورد"], purchaseOrderNo: ["Purchase order", "أمر الشراء"], receivedAt: ["Received on", "تاريخ الاستلام"],
  damaged: ["Damaged", "تالف"], unitCost: ["Unit cost", "تكلفة الوحدة"], value: ["Value", "القيمة"], paidTo: ["Paid to", "مدفوع إلى"],
  bankAccount: ["Bank account", "الحساب البنكي"], onAccount: ["Kept on account", "رصيد على الحساب"], paymentStatus: ["Payment", "الدفع"],
  preparedBy: ["Prepared by", "أعده"], approvedBy: ["Approved by", "اعتمده"], checkedBy: ["Checked by", "راجعه"], authorisedBy: ["Authorised by", "اعتمده"],
  supplierSignature: ["Supplier signature", "توقيع المورد"], dispatchedBy: ["Dispatched by", "أرسله"], storeKeeper: ["Store keeper", "أمين المخزن"],
  requested: ["Requested", "المطلوب"], dispatched: ["Dispatched", "المرسل"], short: ["Short", "النقص"], source: ["Source", "المصدر"],
  postedBy: ["Posted by", "قيده"], reason: ["Reason", "السبب"], billNo: ["Bill / item", "الفاتورة"], forJob: ["For job", "لبطاقة العمل"],
  enteredBy: ["Entered by", "أدخله"], creditNoteBy: ["Issued by", "أصدره"], customerRef: ["Customer ref.", "مرجع العميل"],
} as const satisfies Record<string, Bi>;

const day = (v: unknown) => {
  if (!v) return "";
  const s = v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : String(v).slice(0, 10);
  return s.split("-").reverse().join("/");
};
const stamp = (v: unknown) => (v ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(v as string)) : "");
const money = (v: unknown) => (v === undefined || v === null || v === "" ? "—" : fmtAED(v as string));
const qty = (v: unknown) => (v === undefined || v === null || v === "" ? "" : D(v as string).toString());
const words = (s: PrintSetup, v: unknown) => (s.lang === "ar" || v === undefined || v === null ? null : amountInWords(v as string));
const label = (s: string | null | undefined) => (s ? s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "");
/** A line's text with its Arabic name under it, as the print language allows. */
const biLine = (lang: PrintSetup["lang"], en: string, ar?: string | null) => (!ar || lang === "en" ? en : lang === "ar" ? ar : `${en}\n${ar}`);
/** A watermark for a document that is not final. */
const notFinal = (status: string | null | undefined) =>
  ({ draft: "Draft", pending_approval: "Not approved", submitted: "Not approved", rejected: "Rejected", cancelled: "Cancelled", amended: "Replaced", quote: "Quotation" } as Record<string, string>)[String(status ?? "")] ?? null;

const base = (s: PrintSetup, ctx: Ctx) => ({
  lang: s.lang, company: s.company, branch: s.branch, printedBy: ctx.fullName || ctx.username, printedAt: stamp(new Date()),
  meta: [] as PdfSpec["meta"], parties: [] as PdfSpec["parties"], rows: [] as string[][], totals: [] as PdfSpec["totals"], notes: [] as PdfSpec["notes"], terms: s.terms,
});
type Built = { spec: PdfSpec; branchId: string; entity: string; fileName: string };
const setup = (branchId: string, kind: Parameters<typeof setupIn>[2]) => withBranchSystemTx(branchId, (c) => setupIn(c, branchId, kind));

async function invoice(ctx: Ctx, id: string, origin: string): Promise<Built> {
  const { invoice: i, lines } = await getInvoice(ctx, id);
  const { setup: s, names } = await invoicePrintSetup(i.branch_id, lines);
  const simplified = i.invoice_kind === "simplified";
  const b = base(s, ctx);
  const spec: PdfSpec = {
    ...b, title: simplified ? PT.simplifiedTaxInvoice : PT.taxInvoice, docNo: i.doc_no, stamp: notFinal(i.status),
    meta: [{ label: PT.date, value: day(i.doc_date) }, { label: PT.due, value: day(i.due_date) }],
    parties: [
      { label: PT.billTo, lines: [i.bill_to_name, i.customer_trn ? `TRN ${i.customer_trn}` : "", i.bill_to_address ?? "", i.mobile && !i.is_walk_in ? i.mobile : ""] },
      { label: i.job_no ? PT.jobNo : PT.counterSale, lines: [i.job_no ? `${i.job_no} · ${[i.registered_in, i.plate_code, i.plate_number].filter(Boolean).join(" ")} · ${[i.make, i.model].filter(Boolean).join(" ")}` : "", i.lpo_no ? `LPO ${i.lpo_no}` : ""] },
    ],
    columns: [{ label: PT.lineNo, w: 4 }, { label: PT.description, w: 30 }, { label: PT.qty, w: 7, align: "right" }, { label: PT.unitPrice, w: 10, align: "right" }, { label: PT.discount, w: 9, align: "right" },
      { label: PT.taxable, w: 11, align: "right" }, { label: PT.vatPct, w: 7, align: "right" }, { label: PT.vat, w: 9, align: "right" }, { label: PT.total, w: 11, align: "right" }],
    rows: lines.map((l: Row) => [String(l.line_no), biLine(s.lang, l.description, names[l.job_line_id] ?? names[l.item_id]), qty(l.qty), money(l.unit_price), money(l.discount_amount),
      money(l.taxable_amount), `${D(l.vat_rate ?? 0).mul(100).toFixed(0)}%`, money(l.vat_amount), money(l.line_total)]),
    totals: [
      { label: PT.taxable, value: money(i.taxable_total) }, { label: PT.vat, value: money(i.vat_total) }, { label: PT.grandTotal, value: money(i.grand_total), strong: true },
      { label: PT.paid, value: money(i.paid_amount) }, ...(Number(i.credited_amount) > 0 ? [{ label: ["Credited", "دائن"] as Bi, value: money(i.credited_amount) }] : []),
      { label: PT.open, value: money(i.open_amount), strong: true },
    ],
    words: words(s, i.grand_total),
    notes: i.notes ? [{ label: L.note, text: i.notes }] : [],
    qr: [`Seller: ${i.legal_name_en}`, `TRN: ${i.company_trn}`, `Invoice: ${i.doc_no}`, `Date: ${day(i.doc_date)}`, `Total AED: ${i.grand_total}`, `VAT AED: ${i.vat_total}`, `${origin}/i/${i.share_token}`].join("\n"),
    sign: [PT.receivedBy, PT.forCompany],
  };
  return { spec, branchId: i.branch_id, entity: "sales_invoice", fileName: i.doc_no };
}

async function creditNote(ctx: Ctx, id: string): Promise<Built> {
  const { cn, lines } = await getCreditNote(ctx, id);
  const s = await setup(cn.branch_id, "credit_note");
  const spec: PdfSpec = {
    ...base(s, ctx), title: PT.creditNote, docNo: cn.doc_no ?? "Waiting for approval", stamp: notFinal(cn.status),
    meta: [{ label: PT.date, value: day(cn.doc_date ?? cn.created_at) }, { label: L.status, value: label(cn.status) }],
    parties: [
      { label: PT.customer, lines: [cn.bill_to_name, cn.customer_trn ? `TRN ${cn.customer_trn}` : ""] },
      { label: PT.againstInvoice, lines: [cn.invoice_no, day(cn.invoice_date)] },
    ],
    columns: [{ label: PT.lineNo, w: 5 }, { label: PT.description, w: 40 }, { label: PT.qty, w: 9, align: "right" }, { label: PT.taxable, w: 14, align: "right" }, { label: PT.vat, w: 12, align: "right" }, { label: PT.total, w: 14, align: "right" }],
    rows: lines.map((l: Row) => [String(l.line_no), l.description, qty(l.qty), money(l.taxable_amount), money(l.vat_amount), money(l.line_total)]),
    totals: [{ label: PT.taxable, value: money(cn.taxable_total) }, { label: PT.vat, value: money(cn.vat_total) }, { label: PT.grandTotal, value: money(cn.grand_total), strong: true }],
    words: words(s, cn.grand_total),
    notes: [{ label: PT.reason, text: [s.lang === "ar" ? cn.reason_name_ar ?? cn.reason_name : cn.reason_name, cn.note].filter(Boolean).join(": ") }],
    sign: [PT.receivedBy, PT.forCompany],
  };
  return { spec, branchId: cn.branch_id, entity: "credit_note", fileName: cn.doc_no ?? `credit-note-${id.slice(0, 8)}` };
}

async function quotation(ctx: Ctx, id: string): Promise<Built> {
  const { q, lines, cust, veh, names, setup: s } = await quotationPrint(ctx, id);
  const no = `${q.doc_no}${q.revision > 1 ? ` rev ${q.revision}` : ""}`;
  const spec: PdfSpec = {
    ...base(s, ctx), title: PT.quotation, docNo: no, stamp: q.status === "cancelled" ? "Cancelled" : null,
    meta: [{ label: PT.date, value: day(q.doc_date) }, { label: PT.validUntil, value: day(q.valid_until) }],
    parties: [
      { label: PT.customer, lines: [displayName(cust), s.lang !== "en" ? cust.name_ar ?? "" : "", cust.mobile ?? "", cust.trn ? `TRN ${cust.trn}` : ""] },
      ...(veh ? [{ label: PT.vehicle, lines: [[veh.make, veh.model, veh.model_year].filter(Boolean).join(" "), [veh.registered_in, veh.plate_code, veh.plate_number].filter(Boolean).join(" "), veh.vin ? `VIN ${veh.vin}` : ""] }] : []),
    ],
    columns: [{ label: PT.lineNo, w: 5 }, { label: PT.description, w: 39 }, { label: PT.qty, w: 8, align: "right" }, { label: PT.unitPrice, w: 12, align: "right" }, { label: PT.discount, w: 11, align: "right" }, { label: PT.vat, w: 11, align: "right" }, { label: PT.total, w: 14, align: "right" }],
    rows: lines.map((l: Row) => [String(l.line_no),
      [biLine(s.lang, l.description, names[l.job_line_id]), l.for_request ? `For: ${l.for_request}` : "", l.decision && l.decision !== "pending" ? label(l.decision) : ""].filter(Boolean).join("\n"),
      qty(l.qty), money(l.unit_price), "line_discount" in l ? money(D(l.line_discount ?? 0).plus(l.doc_discount_share ?? 0).toFixed(2)) : "—", money(l.vat_amount), money(l.line_total)]),
    totals: [{ label: PT.taxable, value: money(q.taxable_total) }, { label: PT.vat, value: money(q.vat_total) }, { label: PT.grandTotal, value: money(q.grand_total), strong: true }],
    words: words(s, q.grand_total),
    notes: [
      ...(q.service_asked ? [{ label: PT.asked, text: q.service_asked }] : []),
      ...(q.enquiry_complaints ? [{ label: PT.complaints, text: q.enquiry_complaints }] : []),
      ...(q.terms ? [{ label: L.terms, text: q.terms }] : []),
    ],
    sign: [PT.customerSignature, PT.forCompany],
  };
  return { spec, branchId: q.branch_id, entity: "quotation", fileName: no };
}

async function receipt(ctx: Ctx, id: string): Promise<Built> {
  const { r, allocations, setup: s } = await receiptPrint(ctx, id);
  const spec: PdfSpec = {
    ...base(s, ctx), title: r.kind === "advance" ? PT.advanceReceipt : PT.receipt, docNo: r.doc_no, stamp: r.cheque_status === "cancelled" || r.cheque_status === "bounced" ? label(r.cheque_status) : null,
    meta: [{ label: PT.date, value: day(r.doc_date) }],
    parties: [
      { label: PT.receivedFrom, lines: [displayName(r), s.lang !== "en" ? r.customer_name_ar ?? "" : "", r.mobile ?? "", r.customer_trn ? `TRN ${r.customer_trn}` : ""] },
      { label: PT.method, lines: [r.method_name ?? r.method, r.cheque_no ? `Cheque ${r.cheque_no}${r.cheque_bank ? `, ${r.cheque_bank}` : ""}${r.cheque_date ? `, ${day(r.cheque_date)}` : ""}` : "", r.reference ? `Ref. ${r.reference}` : "", r.job_no ? `Job card ${r.job_no}` : ""] },
    ],
    columns: [{ label: PT.against, w: 70 }, { label: PT.amount, w: 30, align: "right" }],
    rows: allocations.length ? allocations.map((a: Row) => [`Invoice ${a.doc_no}${a.reversed ? " (reversed)" : ""}`, money(a.amount)])
      : [[r.kind === "advance" ? "Advance held on the customer's account" : "On account", money(r.amount)]],
    totals: [...(Number(r.vat_amount) > 0 ? [{ label: PT.vat, value: money(r.vat_amount) }] : []), { label: PT.amount, value: money(r.amount), strong: true }],
    words: words(s, r.amount),
    notes: [],
    sign: [PT.receivedBy, PT.forCompany],
  };
  return { spec, branchId: r.branch_id, entity: "receipt", fileName: r.doc_no };
}

async function jobCard(ctx: Ctx, id: string): Promise<Built> {
  const { job: j, lines, amounts, techs, names, setup: s } = await jobCardPrint(ctx, id);
  const sum = (f: "taxable" | "vat" | "total") => lines.filter((l: Row) => l.approval_status === "approved").reduce((t, l: Row) => t.plus(amounts?.[l.id]?.[f] ?? 0), D(0));
  const spec: PdfSpec = {
    ...base(s, ctx), title: PT.jobCard, docNo: j.doc_no, stamp: !j.checked_in_at ? "Draft" : j.status === "cancelled" ? "Cancelled" : null,
    meta: [{ label: PT.date, value: day(j.doc_date) }, { label: PT.checkedIn, value: stamp(j.checked_in_at) }, { label: PT.promised, value: stamp(j.promised_at) }],
    parties: [
      { label: PT.customer, lines: [displayName(j), s.lang !== "en" ? j.customer_name_ar ?? "" : "", j.mobile ?? "", j.trn ? `TRN ${j.trn}` : "", j.lpo_no ? `LPO ${j.lpo_no}` : ""] },
      { label: PT.vehicle, lines: [[j.registered_in, j.plate_code, j.plate_number].filter(Boolean).join(" "), [j.make, j.model, j.model_year].filter(Boolean).join(" "), j.vin ? `VIN ${j.vin}` : "",
        j.odometer_in != null ? `Odometer ${Number(j.odometer_in).toLocaleString("en-AE")} km` : "", j.fuel_level != null ? `Fuel ${j.fuel_level}/8` : ""] },
      { label: PT.advisor, lines: [j.advisor_name ?? "—", `${j.enquiry_no ?? ""}${j.source_quote_no ? ` / ${j.source_quote_no}` : ""}`] },
    ],
    columns: [{ label: PT.lineNo, w: 4 }, { label: PT.description, w: 34 }, { label: PT.type, w: 8 }, { label: PT.qty, w: 6, align: "right" }, { label: PT.technician, w: 14 },
      ...(amounts ? [{ label: PT.taxable, w: 11, align: "right" as const }, { label: PT.vat, w: 9, align: "right" as const }, { label: PT.total, w: 11, align: "right" as const }] : [])],
    rows: lines.map((l: Row, i: number) => [String(i + 1), [biLine(s.lang, l.description, names[l.id]), l.part_no ? `Part ${l.part_no}` : "", l.approval_status === "pending" ? "Awaiting the customer's approval" : ""].filter(Boolean).join("\n"),
      l.line_type === "labour" ? "Labour" : "Part", qty(l.qty), techs[l.id] ?? l.technician_name ?? "",
      ...(amounts ? [money(amounts[l.id]?.taxable ?? 0), money(amounts[l.id]?.vat ?? 0), money(amounts[l.id]?.total ?? 0)] : [])]),
    totals: amounts && lines.length ? [{ label: PT.taxable, value: money(sum("taxable").toFixed(2)) }, { label: PT.vat, value: money(sum("vat").toFixed(2)) }, { label: PT.grandTotal, value: money(sum("total").toFixed(2)), strong: true }] : [],
    notes: [
      ...((j.enquiry_complaints ?? j.complaints) ? [{ label: PT.complaints, text: String(j.enquiry_complaints ?? j.complaints) }] : []),
      ...(j.valuables ? [{ label: PT.valuables, text: j.valuables }] : []),
    ],
    sign: [PT.customerSignature, PT.serviceAdvisorSign, PT.qcBy],
  };
  return { spec, branchId: j.branch_id, entity: "job_card", fileName: j.doc_no };
}

async function salesOrder(ctx: Ctx, id: string): Promise<Built> {
  const r = await getOrder(ctx, id);
  const o = r.o as Row;
  const s = await setup(o.branch_id, "quotation");
  const p = r.showPrices;
  const spec: PdfSpec = {
    ...base(s, ctx), title: o.status === "quote" ? L.tradeQuote : L.salesOrder, docNo: o.doc_no, stamp: o.status === "cancelled" ? "Cancelled" : null,
    meta: [{ label: PT.date, value: day(o.created_at) }, { label: PT.validUntil, value: day(o.valid_until) }, { label: L.status, value: label(o.status) }],
    parties: [{ label: PT.customer, lines: [o.customer_name, s.lang !== "en" ? o.customer_name_ar ?? "" : "", o.mobile ?? "", o.customer_trn ? `TRN ${o.customer_trn}` : ""] },
      ...(o.customer_ref ? [{ label: L.customerRef, lines: [o.customer_ref] }] : [])],
    columns: [{ label: PT.lineNo, w: 5 }, { label: PT.partNo, w: 13 }, { label: PT.description, w: 32 }, { label: PT.qty, w: 8, align: "right" },
      ...(p ? [{ label: PT.unitPrice, w: 11, align: "right" as const }, { label: PT.discount, w: 9, align: "right" as const }, { label: PT.vat, w: 9, align: "right" as const }, { label: PT.total, w: 13, align: "right" as const }] : [])],
    rows: (r.lines as Row[]).map((l) => [String(l.line_no), l.part_no ?? "", biLine(s.lang, l.description, l.name_ar), qty(l.qty),
      ...(p ? [money(l.unit_price), money(l.discount_amount), money(l.vat_amount), money(l.line_total)] : [])]),
    totals: p ? [{ label: PT.taxable, value: money(o.taxable_total) }, { label: PT.vat, value: money(o.vat_total) }, { label: PT.grandTotal, value: money(o.grand_total), strong: true }] : [],
    words: p ? words(s, o.grand_total) : null,
    notes: o.notes ? [{ label: L.note, text: o.notes }] : [],
    sign: [PT.customerSignature, PT.forCompany],
  };
  return { spec, branchId: o.branch_id, entity: "sales_order", fileName: o.doc_no };
}

async function deliveryNote(ctx: Ctx, id: string): Promise<Built> {
  const { d: n, lines, setup: s } = await deliveryNotePrint(ctx, id);
  const spec: PdfSpec = {
    ...base(s, ctx), title: PT.deliveryNote, docNo: n.doc_no,
    meta: [{ label: PT.date, value: day(n.delivered_at) }, { label: PT.salesOrder, value: n.order_no }],
    parties: [{ label: PT.deliverTo, lines: [n.customer_name, s.lang !== "en" ? n.customer_name_ar ?? "" : "", n.address ?? "", n.mobile ?? "", n.customer_trn ? `TRN ${n.customer_trn}` : ""] },
      { label: PT.vehicleRef, lines: [n.vehicle_ref ?? "—", n.customer_ref ? `LPO ${n.customer_ref}` : ""] }],
    columns: [{ label: PT.lineNo, w: 6 }, { label: PT.part, w: 22 }, { label: PT.description, w: 56 }, { label: PT.qty, w: 16, align: "right" }],
    rows: lines.map((l: Row, k: number) => [String(k + 1), l.part_no ?? "", biLine(s.lang, l.description, l.name_ar), qty(l.qty)]),
    totals: [],
    notes: [{ label: PT.goodsReceived, text: n.received_by_name ?? "" }],
    sign: [PT.receivedBy, PT.forCompany],
  };
  return { spec, branchId: n.branch_id, entity: "delivery_note", fileName: n.doc_no };
}

async function purchaseOrder(ctx: Ctx, id: string): Promise<Built> {
  const { po, lines, approvals } = await getPo(ctx, id);
  const s = await setup(po.branch_id, "purchase_order");
  const cost = "grand_total" in po;
  const sup = await withTx(ctx, async (c) => (await c.query("SELECT name_ar, trn, phone, email FROM supplier WHERE id = $1", [po.supplier_id])).rows[0] ?? {});
  const approved = [...approvals].reverse().find((a: Row) => a.action === "approved" || a.action === "approve");
  const spec: PdfSpec = {
    ...base(s, ctx), title: L.purchaseOrder, docNo: po.doc_no, stamp: notFinal(po.status),
    meta: [{ label: L.orderDate, value: day(po.doc_date ?? po.created_at) }, { label: L.deliveryDate, value: day(po.delivery_date) },
      { label: L.status, value: PO_STAGE_LABEL[po.stage] ?? label(po.status) }, { label: L.paymentStatus, value: po.pay_status ? PAY_STATUS_LABEL[po.pay_status] ?? "" : "" }],
    parties: [
      { label: L.supplier, lines: [`${po.supplier_name} (${po.supplier_code})`, s.lang !== "en" ? sup.name_ar ?? "" : "", [sup.phone, sup.email].filter(Boolean).join(" · "), sup.trn ? `TRN ${sup.trn}` : ""] },
      { label: PT.deliverTo, lines: [`${s.branch.name_en} branch (${po.branch_code})`, [s.branch.address, s.branch.emirate].filter(Boolean).join(", "), s.branch.phone ?? "",
        po.import_declaration_no ? `Import declaration ${po.import_declaration_no}` : ""] },
    ],
    columns: [{ label: PT.lineNo, w: 4 }, { label: PT.partNo, w: 12 }, { label: PT.description, w: 26 }, { label: PT.qty, w: 6, align: "right" }, { label: L.received, w: 9, align: "right" },
      ...(cost ? [{ label: PT.unitPrice, w: 10, align: "right" as const }, { label: PT.discount, w: 9, align: "right" as const }, { label: L.net, w: 10, align: "right" as const }, { label: PT.vat, w: 8, align: "right" as const }, { label: PT.total, w: 11, align: "right" as const }]
        : [{ label: PT.vatPct, w: 8 }])],
    rows: lines.map((l: Row) => [String(l.line_no), l.part_no ?? "", [l.description, l.job_no ? `For job ${l.job_no}` : ""].filter(Boolean).join("\n"), qty(l.qty), qty(l.received_qty),
      ...(cost ? [money(l.unit_price), money(l.discount ?? 0), money(l.net_amount), money(l.vat_amount), money(l.line_total)] : [l.vat_code ?? ""])]),
    totals: cost ? [{ label: L.net, value: money(po.net_total) }, { label: PT.vat, value: money(po.vat_total) }, { label: PT.grandTotal, value: money(po.grand_total), strong: true }] : [],
    words: cost ? words(s, po.grand_total) : null,
    notes: [...(po.terms ? [{ label: L.terms, text: po.terms }] : []), ...(po.note ? [{ label: L.note, text: po.note }] : []),
      ...(approved ? [{ label: L.approvedBy, text: `${approved.full_name ?? ""} · ${stamp(approved.at)}` }] : [])],
    sign: [L.preparedBy, L.approvedBy, L.supplierSignature],
  };
  return { spec, branchId: po.branch_id, entity: "purchase_order", fileName: po.doc_no };
}

/** A goods received note or a return to the supplier is read through its purchase order, with the same access. */
async function poOf(ctx: Ctx, table: "grn" | "supplier_return", id: string) {
  assertCan(ctx, "purchasing", "view");
  const head = await withTx(ctx, async (c) => (await c.query(table === "grn" ? "SELECT po_id FROM grn WHERE id = $1" : "SELECT g.po_id FROM supplier_return r JOIN grn g ON g.id = r.grn_id WHERE r.id = $1", [id])).rows[0]);
  if (!head) throw notFound(table === "grn" ? "Goods received note" : "Return to supplier");
  return getPo(ctx, head.po_id);
}

async function grn(ctx: Ctx, id: string): Promise<Built> {
  const { po } = await poOf(ctx, "grn", id);
  const cost = canSee(ctx, "purchase_cost", po.branch_id);
  const { g, lines } = await withTx(ctx, async (c) => ({
    g: (await c.query("SELECT g.*, u.full_name FROM grn g LEFT JOIN app_user u ON u.id = g.received_by WHERE g.id = $1", [id])).rows[0],
    lines: (await c.query(
      `SELECT gl.*, i.part_no, coalesce(gl.description, i.description) item_description, pl.line_no FROM grn_line gl LEFT JOIN item i ON i.id = gl.item_id
         LEFT JOIN po_line pl ON pl.id = gl.po_line_id WHERE gl.grn_id = $1 ORDER BY pl.line_no NULLS LAST, i.part_no`, [id])).rows,
  }));
  const s = await setup(g.branch_id, "grn");
  const total = lines.reduce((t: ReturnType<typeof D>, l: Row) => t.plus(l.value ?? 0), D(0));
  const spec: PdfSpec = {
    ...base(s, ctx), title: L.grn, docNo: g.doc_no,
    meta: [{ label: L.receivedAt, value: stamp(g.received_at) }, { label: L.purchaseOrderNo, value: po.doc_no }],
    parties: [{ label: L.supplier, lines: [`${po.supplier_name} (${po.supplier_code})`, g.delivery_note ? `Delivery note ${g.delivery_note}` : ""] },
      { label: PT.receivedBy, lines: [g.full_name ?? "", `${s.branch.name_en} branch`] }],
    columns: [{ label: PT.lineNo, w: 5 }, { label: PT.partNo, w: 15 }, { label: PT.description, w: cost ? 36 : 52 }, { label: PT.qty, w: 9, align: "right" }, { label: L.damaged, w: 9, align: "right" },
      ...(cost ? [{ label: L.unitCost, w: 12, align: "right" as const }, { label: L.value, w: 13, align: "right" as const }] : [])],
    rows: lines.map((l: Row, k: number) => [String(l.line_no ?? k + 1), l.part_no ?? "", [l.item_description, l.dot_code ? `DOT ${l.dot_code}` : ""].filter(Boolean).join("\n"), qty(l.qty), Number(l.damaged_qty) > 0 ? qty(l.damaged_qty) : "",
      ...(cost ? [money(l.unit_cost), money(l.value)] : [])]),
    totals: cost ? [{ label: [`Value received (before VAT)`, "قيمة المستلم قبل الضريبة"], value: money(total.toFixed(2)), strong: true }] : [],
    notes: [],
    sign: [L.storeKeeper, L.checkedBy, L.supplierSignature],
  };
  return { spec, branchId: g.branch_id, entity: "grn", fileName: g.doc_no };
}

async function supplierReturn(ctx: Ctx, id: string): Promise<Built> {
  const { po, returns } = await poOf(ctx, "supplier_return", id);
  const r = (returns as Row[]).find((x) => x.id === id)!;
  const cost = canSee(ctx, "purchase_cost", po.branch_id);
  const lines = await withTx(ctx, async (c) => (await c.query(
    `SELECT rl.*, i.part_no, coalesce(gl.description, i.description) item_description FROM supplier_return_line rl JOIN grn_line gl ON gl.id = rl.grn_line_id LEFT JOIN item i ON i.id = gl.item_id
      WHERE rl.return_id = $1 ORDER BY i.part_no`, [id])).rows);
  const s = await setup(r.branch_id, "supplier_return");
  const spec: PdfSpec = {
    ...base(s, ctx), title: L.supplierReturn, docNo: r.doc_no,
    meta: [{ label: PT.date, value: stamp(r.created_at) }, { label: L.purchaseOrderNo, value: po.doc_no }, { label: L.grn, value: r.grn_no }],
    parties: [{ label: L.supplier, lines: [`${po.supplier_name} (${po.supplier_code})`] }, { label: L.reason, lines: [r.reason_name ?? label(r.reason), r.note ?? ""] }],
    columns: [{ label: PT.lineNo, w: 6 }, { label: PT.partNo, w: 18 }, { label: PT.description, w: 50 }, { label: PT.qty, w: 12, align: "right" }, ...(cost ? [{ label: L.value, w: 14, align: "right" as const }] : [])],
    rows: lines.map((l: Row, k: number) => [String(k + 1), l.part_no ?? "", l.item_description ?? "", qty(l.qty), ...(cost ? [money(l.value)] : [])]),
    totals: cost ? [{ label: L.value, value: money(r.value), strong: true }] : [],
    notes: [],
    sign: [L.dispatchedBy, L.supplierSignature],
  };
  return { spec, branchId: r.branch_id, entity: "supplier_return", fileName: r.doc_no };
}

async function supplierBill(ctx: Ctx, id: string): Promise<Built> {
  const { bill: b, lines } = await getBill(ctx, id);
  const s = await setup(b.branch_id, "supplier_bill");
  const cost = "grand_total" in b;
  const extra = await withTx(ctx, async (c) => ({
    sup: (await c.query("SELECT code, name_ar, trn FROM supplier WHERE id = $1", [b.supplier_id])).rows[0] ?? {},
    by: b.created_by ? (await c.query("SELECT full_name FROM app_user WHERE id = $1", [b.created_by])).rows[0]?.full_name ?? "" : "",
  }));
  const paid = cost ? D(b.paid_amount ?? 0) : null;
  const spec: PdfSpec = {
    ...base(s, ctx), title: L.supplierBill, docNo: b.doc_no ?? "Draft", stamp: notFinal(b.status),
    meta: [{ label: PT.date, value: day(b.invoice_date) }, { label: PT.due, value: day(b.due_date) }, { label: L.status, value: label(b.status) },
      { label: L.paymentStatus, value: paid && b.status === "posted" ? (paid.gte(b.grand_total) ? "Paid" : paid.gt(0) ? "Partly paid" : "Unpaid") : "" }],
    parties: [
      { label: L.supplier, lines: [`${b.supplier_name}${extra.sup.code ? ` (${extra.sup.code})` : ""}`, s.lang !== "en" ? extra.sup.name_ar ?? "" : "", extra.sup.trn ? `TRN ${extra.sup.trn}` : ""] },
      { label: L.supplierInvoice, lines: [b.supplier_invoice_no ?? "", b.import_declaration_no ? `Import declaration ${b.import_declaration_no}` : "", b.match_status ? `Match: ${label(b.match_status)}` : ""] },
    ],
    columns: [{ label: PT.lineNo, w: 5 }, { label: PT.description, w: cost ? 37 : 70 }, { label: PT.qty, w: 8, align: "right" },
      ...(cost ? [{ label: PT.unitPrice, w: 12, align: "right" as const }, { label: PT.vatPct, w: 8 }, { label: L.net, w: 12, align: "right" as const }, { label: PT.vat, w: 10, align: "right" as const }] : [{ label: PT.vatPct, w: 17 }])],
    rows: lines.map((l: Row, k: number) => [String(k + 1), [l.description, l.expense_type ? `Expense: ${label(l.expense_type)}` : "", l.match_note ?? ""].filter(Boolean).join("\n"), qty(l.qty),
      ...(cost ? [money(l.unit_price), l.vat_code ?? "", money(l.net_amount), money(l.vat_amount)] : [l.vat_code ?? ""])]),
    totals: cost ? [{ label: L.net, value: money(b.net_total) }, { label: PT.vat, value: money(b.vat_total) }, { label: PT.grandTotal, value: money(b.grand_total), strong: true },
      { label: PT.paid, value: money(b.paid_amount ?? 0) }, { label: PT.open, value: money(D(b.grand_total).minus(b.paid_amount ?? 0).toFixed(2)), strong: true }] : [],
    words: cost ? words(s, b.grand_total) : null,
    notes: extra.by ? [{ label: L.enteredBy, text: `${extra.by} · ${stamp(b.created_at)}` }] : [],
    sign: [L.preparedBy, L.checkedBy, L.approvedBy],
  };
  return { spec, branchId: b.branch_id, entity: "supplier_bill", fileName: b.doc_no ?? `bill-${id.slice(0, 8)}` };
}

async function supplierPayment(ctx: Ctx, id: string): Promise<Built> {
  const r = await withTx(ctx, async (c) => {
    const p = (await c.query(
      `SELECT p.*, s.name_en supplier_name, s.code supplier_code, s.name_ar supplier_name_ar, s.trn supplier_trn, ba.name bank_name, ba.bank_name bank, po.doc_no po_no, u.full_name posted_by_name
         FROM supplier_payment p JOIN supplier s ON s.id = p.supplier_id LEFT JOIN bank_account ba ON ba.id = p.bank_account_id LEFT JOIN purchase_order po ON po.id = p.po_id
         LEFT JOIN app_user u ON u.id = p.posted_by WHERE p.id = $1`, [id])).rows[0];
    if (!p) throw notFound("Supplier payment");
    assertCan(ctx, "accounting", "view", p.branch_id);
    const alloc = (await c.query(
      `SELECT coalesce(sb.doc_no, o.bill_no) doc_no, sb.supplier_invoice_no, coalesce(sb.invoice_date, o.bill_date) doc_date, a.amount, a.reversed
         FROM supplier_payment_allocation a LEFT JOIN supplier_bill sb ON sb.id = a.bill_id LEFT JOIN opening_item o ON o.id = a.opening_item_id WHERE a.payment_id = $1 ORDER BY a.at`, [id])).rows;
    return { p, alloc };
  });
  const { p, alloc } = r;
  const s = await setup(p.branch_id, "supplier_payment");
  const spec: PdfSpec = {
    ...base(s, ctx), title: L.paymentVoucher, docNo: p.doc_no, stamp: p.cheque_status === "cancelled" ? "Cancelled" : null,
    meta: [{ label: PT.date, value: day(p.doc_date) }, ...(p.po_no ? [{ label: L.purchaseOrderNo, value: p.po_no }] : [])],
    parties: [
      { label: L.paidTo, lines: [`${p.supplier_name} (${p.supplier_code})`, s.lang !== "en" ? p.supplier_name_ar ?? "" : "", p.supplier_trn ? `TRN ${p.supplier_trn}` : ""] },
      { label: PT.method, lines: [label(p.method), p.bank_name ? `${p.bank_name}${p.bank ? ` · ${p.bank}` : ""}` : "", p.cheque_no ? `Cheque ${p.cheque_no}, ${day(p.cheque_date)}${p.cheque_status ? ` (${label(p.cheque_status)})` : ""}` : "", p.reference ? `Ref. ${p.reference}` : ""] },
    ],
    columns: [{ label: L.billNo, w: 30 }, { label: L.supplierInvoice, w: 28 }, { label: PT.date, w: 18 }, { label: PT.amount, w: 24, align: "right" }],
    rows: [...alloc.map((a: Row) => [`${a.doc_no ?? ""}${a.reversed ? " (reversed)" : ""}`, a.supplier_invoice_no ?? (a.doc_no ? "Opening balance" : ""), day(a.doc_date), money(a.amount)]),
      ...(Number(p.on_account) > 0 ? [[p.po_no ? `Advance against ${p.po_no}` : "On account", "", "", money(p.on_account)]] : [])],
    totals: [...(Number(p.on_account) > 0 ? [{ label: L.onAccount, value: money(p.on_account) }] : []), { label: PT.amount, value: money(p.amount), strong: true }],
    words: words(s, p.amount),
    notes: p.posted_by_name ? [{ label: L.postedBy, text: `${p.posted_by_name} · ${stamp(p.posted_at)}` }] : [],
    sign: [L.preparedBy, L.authorisedBy, PT.receivedBy],
  };
  return { spec, branchId: p.branch_id, entity: "supplier_payment", fileName: p.doc_no };
}

async function voucher(ctx: Ctx, id: string): Promise<Built> {
  const r = await getVoucher(ctx, id);
  const v = r.voucher;
  const s = await setup(v.branch_id, "voucher");
  const titles: Record<string, Bi> = { payment: ["Payment Voucher", "سند صرف"], receipt: ["Receipt Voucher", "سند قبض"], journal: ["Journal Voucher", "قيد يومية"],
    contra: ["Contra Voucher", "سند تحويل"], debit_note: ["Debit Note", "إشعار مدين"], credit_note: ["Credit Note", "إشعار دائن"] };
  const title: Bi = titles[v.voucher_type] ?? [`${VOUCHER_TYPES[v.voucher_type] ?? label(v.voucher_type)} Voucher`, "سند"];
  const approved = [...(r.history ?? [])].reverse().find((h: Row) => /approv/.test(String(h.action)));
  const dr = r.lines.reduce((t, l: Row) => t.plus(l.debit ?? 0), D(0)), cr = r.lines.reduce((t, l: Row) => t.plus(l.credit ?? 0), D(0));
  const spec: PdfSpec = {
    ...base(s, ctx), title, docNo: v.doc_no ?? "Waiting for approval", stamp: notFinal(v.status),
    meta: [{ label: PT.date, value: day(v.voucher_date) }, { label: L.branch, value: v.branch_code }, { label: L.status, value: label(v.status) }],
    parties: [],
    columns: [{ label: PT.lineNo, w: 5 }, { label: L.account, w: 30 }, { label: L.party, w: 20 }, { label: L.narration, w: 21 }, { label: L.debit, w: 12, align: "right" }, { label: L.credit, w: 12, align: "right" }],
    rows: r.lines.map((l: Row) => [String(l.line_no), `${l.code} · ${l.name}`, l.party ?? "", l.narration ?? "", Number(l.debit) > 0 ? money(l.debit) : "", Number(l.credit) > 0 ? money(l.credit) : ""]),
    footRows: [["", "Total", "", "", money(dr.toFixed(2)), money(cr.toFixed(2))]],
    totals: [{ label: PT.amount, value: money(v.total), strong: true }],
    words: words(s, v.total),
    notes: [...(v.narration ? [{ label: L.narration, text: v.narration }] : []), { label: L.enteredBy, text: `${v.created_by_name ?? ""} · ${stamp(v.created_at)}` },
      ...(approved ? [{ label: L.approvedBy, text: `${approved.full_name ?? ""} · ${stamp(approved.at)}` }] : []), ...(v.reject_reason ? [{ label: L.reason, text: v.reject_reason }] : [])],
    sign: [L.preparedBy, L.checkedBy, L.authorisedBy, PT.receivedBy],
  };
  return { spec, branchId: v.branch_id, entity: "voucher", fileName: v.doc_no ?? `voucher-${id.slice(0, 8)}` };
}

async function journal(ctx: Ctx, id: string): Promise<Built> {
  const { journal: j, lines } = await getJournal(ctx, id);
  if (!can(ctx, "accounting", "view", j.branch_id) && !lines.some((l: Row) => can(ctx, "accounting", "view", l.branch_id))) throw forbidden();
  const s = await setup(j.branch_id, "journal");
  const dr = lines.reduce((t, l: Row) => t.plus(l.debit ?? 0), D(0)), cr = lines.reduce((t, l: Row) => t.plus(l.credit ?? 0), D(0));
  const multi = new Set(lines.map((l: Row) => l.branch_code)).size > 1;
  const spec: PdfSpec = {
    ...base(s, ctx), title: L.journalVoucher, docNo: j.doc_no,
    meta: [{ label: PT.date, value: day(j.journal_date) }, { label: L.branch, value: j.branch_code }, { label: L.source, value: label(j.source_type) }],
    parties: [],
    columns: [{ label: L.account, w: multi ? 30 : 34 }, ...(multi ? [{ label: L.branch, w: 8 }] : []), { label: L.party, w: 20 }, { label: L.narration, w: multi ? 18 : 22 }, { label: L.debit, w: 12, align: "right" as const }, { label: L.credit, w: 12, align: "right" as const }],
    rows: lines.map((l: Row) => [`${l.code} · ${l.name}`, ...(multi ? [l.branch_code] : []), l.customer_name?.trim() || l.supplier_name || "", l.narration ?? "", Number(l.debit) > 0 ? money(l.debit) : "", Number(l.credit) > 0 ? money(l.credit) : ""]),
    footRows: [["Total", ...(multi ? [""] : []), "", "", money(dr.toFixed(2)), money(cr.toFixed(2))]],
    totals: [],
    notes: [...(j.narration ? [{ label: L.narration, text: j.narration }] : []), { label: L.postedBy, text: `${j.posted_by_name ?? "The system"} · ${stamp(j.posted_at)}` }],
    sign: [L.preparedBy, L.checkedBy, L.approvedBy],
  };
  return { spec, branchId: j.branch_id, entity: "journal", fileName: j.doc_no };
}

async function transfer(ctx: Ctx, id: string): Promise<Built> {
  const { t, lines } = await getTransfer(ctx, id);
  const s = await setup(t.from_branch_id, "transfer");
  const cost = lines.some((l: Row) => "unit_cost" in l);
  const value = cost ? lines.reduce((a, l: Row) => a.plus(D(l.unit_cost ?? 0).mul(Number(l.dispatched_qty) > 0 ? l.dispatched_qty : l.qty)), D(0)) : null;
  const spec: PdfSpec = {
    ...base(s, ctx), title: L.transfer, docNo: t.doc_no, stamp: t.status === "cancelled" || t.status === "rejected" ? label(t.status) : null,
    meta: [{ label: PT.date, value: stamp(t.created_at) }, { label: L.status, value: label(t.status) }],
    parties: [{ label: L.from, lines: [`${t.from_name} (${t.from_code})`] }, { label: L.to, lines: [`${t.to_name} (${t.to_code})`] }],
    columns: [{ label: PT.lineNo, w: 5 }, { label: PT.partNo, w: 14 }, { label: PT.description, w: cost ? 29 : 39 }, { label: L.requested, w: 9, align: "right" }, { label: L.dispatched, w: 9, align: "right" },
      { label: L.received, w: 9, align: "right" }, { label: L.short, w: 10 }, ...(cost ? [{ label: L.value, w: 10, align: "right" as const }] : [])],
    rows: lines.map((l: Row, k: number) => [String(k + 1), l.part_no ?? "", [l.description, l.job_no ? `For job ${l.job_no}` : ""].filter(Boolean).join("\n"), qty(l.qty), qty(l.dispatched_qty), qty(l.received_qty),
      Number(l.short_qty) > 0 ? `${qty(l.short_qty)}${l.short_reason ? ` ${label(l.short_reason)}` : ""}` : "", ...(cost ? [money(D(l.unit_cost ?? 0).mul(Number(l.dispatched_qty) > 0 ? l.dispatched_qty : l.qty).toFixed(2))] : [])]),
    totals: value ? [{ label: L.value, value: money(value.toFixed(2)), strong: true }] : [],
    notes: [...(t.reason ? [{ label: L.reason, text: label(t.reason) }] : []), ...(t.note ? [{ label: L.note, text: t.note }] : [])],
    sign: [L.dispatchedBy, PT.receivedBy, L.approvedBy],
  };
  return { spec, branchId: t.from_branch_id, entity: "transfer", fileName: t.doc_no };
}

/** Builds the document's content (used by the PDF and by the tests). */
export async function pdfSpec(ctx: Ctx, kind: PdfKind, id: string, origin = ""): Promise<Built> {
  switch (kind) {
    case "invoice": return invoice(ctx, id, origin);
    case "credit_note": return creditNote(ctx, id);
    case "quotation": return quotation(ctx, id);
    case "receipt": return receipt(ctx, id);
    case "job_card": return jobCard(ctx, id);
    case "sales_order": return salesOrder(ctx, id);
    case "delivery_note": return deliveryNote(ctx, id);
    case "purchase_order": return purchaseOrder(ctx, id);
    case "grn": return grn(ctx, id);
    case "supplier_return": return supplierReturn(ctx, id);
    case "supplier_bill": return supplierBill(ctx, id);
    case "supplier_payment": return supplierPayment(ctx, id);
    case "voucher": return voucher(ctx, id);
    case "journal": return journal(ctx, id);
    case "transfer": return transfer(ctx, id);
  }
}

/** The PDF file of one document, with a safe file name, and the download written to the audit log. */
export async function documentPdf(ctx: Ctx, kind: PdfKind, id: string, origin = "") {
  const b = await pdfSpec(ctx, kind, id, origin);
  const bytes = await renderPdf(b.spec);
  await withTx(ctx, (c) => audit(c, ctx, b.entity, id, "pdf_downloaded", { kind, doc_no: b.spec.docNo }, b.branchId));
  return { bytes, fileName: `${b.fileName.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || kind}.pdf` };
}
