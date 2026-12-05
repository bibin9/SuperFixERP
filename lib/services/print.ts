import type { PoolClient } from "pg";
import { Ctx, assertCan, redact } from "../access";
import { calcDocument } from "../money";
import { withTx, withBranchSystemTx } from "../db";
import { forbidden, notFound } from "../errors";
import { getSetting } from "./settings";
import { getJob, QLINE_FIELDS, Q_FIELDS } from "./jobs";
import { getEnquiry } from "./enquiries";
import { printLang, type PrintLang } from "../print-text";
import { itemTagsIn } from "./item-tags";

/**
 * OT-08: printed documents in English and Arabic. The admin sets the language (both, en, ar) and the
 * terms at the foot of each document under Settings, Printing; a branch setting overrides the company one.
 */
export type DocKind = "invoice" | "quotation" | "job_card" | "receipt" | "credit_note" | "delivery_note"
  // PDF export (client, 5 Dec): purchase and accounting documents read the same print settings.
  | "purchase_order" | "grn" | "supplier_return" | "supplier_bill" | "supplier_payment" | "voucher" | "journal" | "transfer";
export type PrintSetup = {
  lang: PrintLang; terms: { en: string; ar: string };
  company: { name_en: string; name_ar: string; trn: string };
  branch: { name_en: string; name_ar: string | null; address: string | null; emirate: string; phone: string | null };
};

export async function setupIn(c: PoolClient, branchId: string, kind: DocKind): Promise<PrintSetup> {
  const co = (await c.query("SELECT legal_name_en, legal_name_ar, trn FROM company LIMIT 1")).rows[0];
  const b = (await c.query("SELECT name_en, name_ar, address, emirate, phone FROM branch WHERE id = $1", [branchId])).rows[0];
  return {
    lang: printLang(await getSetting(c, "print.language", branchId, "both")),
    terms: { en: String(await getSetting(c, `print.terms_${kind}_en`, branchId, "")), ar: String(await getSetting(c, `print.terms_${kind}_ar`, branchId, "")) },
    company: { name_en: co.legal_name_en, name_ar: co.legal_name_ar, trn: co.trn }, branch: b,
  };
}

/** Arabic names of the parts and services on document lines, by job line or item id. */
async function arabicNamesIn(c: PoolClient, jobLineIds: string[], itemIds: string[]) {
  const out: Record<string, string> = {};
  if (jobLineIds.length) for (const r of (await c.query(
    `SELECT l.id, coalesce(i.name_ar, s.name_ar) ar FROM job_line l LEFT JOIN item i ON i.id = l.item_id LEFT JOIN service s ON s.id = l.service_id
      WHERE l.id = ANY($1::uuid[])`, [jobLineIds])).rows) if (r.ar) out[r.id] = r.ar;
  if (itemIds.length) for (const r of (await c.query("SELECT id, name_ar FROM item WHERE id = ANY($1::uuid[]) AND name_ar IS NOT NULL", [itemIds])).rows) out[r.id] = r.name_ar;
  return out;
}

/**
 * For the invoice, which is also printed from the customer's share link: the caller has already
 * checked access to the invoice, so this reads only the shared print settings and the line names.
 */
export async function invoicePrintSetup(branchId: string, lines: { job_line_id?: string | null; item_id?: string | null }[], kind: DocKind = "invoice") {
  return withBranchSystemTx(branchId, async (c) => {
    const names = await arabicNamesIn(c, lines.map((l) => l.job_line_id).filter(Boolean) as string[], lines.map((l) => l.item_id).filter(Boolean) as string[]);
    const tags = await itemTagsIn(c, lines.flatMap((l) => [l.item_id, l.job_line_id]));
    return { setup: await setupIn(c, branchId, kind), names, tags };
  });
}

export async function quotationPrint(ctx: Ctx, quotationId: string) {
  const head = await withTx(ctx, async (c) => (await c.query("SELECT enquiry_id, job_card_id FROM quotation WHERE id = $1", [quotationId])).rows[0]);
  if (!head) throw notFound("Quotation");
  // Reading the enquiry or job card checks access to it and hides fields the user may not see.
  const owner = head.job_card_id ? await getJob(ctx, head.job_card_id) : await getEnquiry(ctx, head.enquiry_id);
  if (!owner.canSeePrices) throw forbidden();
  return withTx(ctx, async (c) => {
    const q = (await c.query(
      `SELECT q.*, coalesce(e.customer_id, j.customer_id) customer_id, coalesce(e.vehicle_id, j.vehicle_id) vehicle_id, e.service_asked, e.complaints enquiry_complaints FROM quotation q
         LEFT JOIN enquiry e ON e.id = q.enquiry_id LEFT JOIN job_card j ON j.id = q.job_card_id WHERE q.id = $1`, [quotationId])).rows[0];
    const lines = (await c.query("SELECT ql.*, jl.for_request FROM quotation_line ql LEFT JOIN job_line jl ON jl.id = ql.job_line_id WHERE ql.quotation_id = $1 ORDER BY ql.line_no", [quotationId])).rows;
    const cust = (await c.query("SELECT customer_type, title, first_name, last_name, company_name, name_ar, mobile, trn FROM customer WHERE id = $1", [q.customer_id])).rows[0];
    const veh = q.vehicle_id ? (await c.query("SELECT make, model, model_year, registered_in, plate_code, plate_number, vin FROM vehicle WHERE id = $1", [q.vehicle_id])).rows[0] : null;
    const names = await arabicNamesIn(c, lines.map((l) => l.job_line_id).filter(Boolean), []);
    const b = q.branch_id as string;
    return { q: redact(ctx, [q], Q_FIELDS, () => b)[0], lines: redact(ctx, lines, QLINE_FIELDS, () => b), cust, veh, names, tags: await itemTagsIn(c, lines.map((l) => l.job_line_id)), setup: await setupIn(c, b, "quotation") };
  });
}

export async function jobCardPrint(ctx: Ctx, jobId: string) {
  const j = await getJob(ctx, jobId);
  return withTx(ctx, async (c) => {
    const cust = (await c.query("SELECT name_ar FROM customer WHERE id = $1", [j.job.customer_id])).rows[0];
    const names = await arabicNamesIn(c, j.lines.map((l) => l.id as string), []);
    // Every technician on a line (a line can have more than one), for the workshop copy.
    const techs: Record<string, string> = {};
    for (const r of (await c.query(
      `SELECT l.id, string_agg(DISTINCT u.full_name, ', ') names FROM job_line l JOIN job_assignment a ON a.job_line_id = l.id JOIN app_user u ON u.id = a.technician_id
        WHERE l.job_card_id = $1 GROUP BY l.id`, [jobId])).rows) techs[r.id] = r.names;
    const checkedInBy = j.job.checked_in_by ? (await c.query("SELECT full_name FROM app_user WHERE id = $1", [j.job.checked_in_by])).rows[0]?.full_name ?? null : null;
    const photos = Number((await c.query("SELECT count(*) n FROM attachment WHERE entity = 'job_checkin' AND entity_id = $1", [jobId])).rows[0].n);
    const lines = j.lines.filter((l) => l.approval_status === "approved" || l.approval_status === "pending");
    // Amounts (UAT, 3 Dec: the printed job card had none). An answered line keeps the amount on its latest quotation;
    // a line not quoted yet is priced from the line itself. Only for users who may see selling prices.
    let amounts: Record<string, { taxable: string; vat: string; total: string }> | null = null;
    if (j.canSeePrices && lines.length) {
      amounts = {};
      const ids = lines.map((l) => l.id as string);
      for (const q of (await c.query(
        `SELECT DISTINCT ON (ql.job_line_id) ql.job_line_id, ql.taxable_amount, ql.vat_amount, ql.line_total FROM quotation_line ql JOIN quotation qq ON qq.id = ql.quotation_id
          WHERE ql.job_line_id = ANY($1::uuid[]) AND qq.status <> 'cancelled' ORDER BY ql.job_line_id, qq.revision DESC`, [ids])).rows)
        amounts[q.job_line_id] = { taxable: q.taxable_amount, vat: q.vat_amount, total: q.line_total };
      const rest = (await c.query(`SELECT l.id, l.qty, l.unit_price, l.discount_amount, coalesce(t.rate, 0) vat_rate FROM job_line l LEFT JOIN tax_code t ON t.code = l.vat_code WHERE l.id = ANY($1::uuid[])`,
        [ids.filter((x) => !amounts![x])])).rows;
      if (rest.length) for (const x of calcDocument(rest.map((l) => ({ key: l.id, qty: l.qty, unitPrice: l.unit_price ?? 0, lineDiscount: l.discount_amount ?? 0, vatRate: l.vat_rate }))).lines)
        amounts[x.key] = { taxable: x.taxable.toFixed(2), vat: x.vat.toFixed(2), total: x.total.toFixed(2) };
    }
    return { job: { ...j.job, customer_name_ar: cust?.name_ar, checked_in_name: checkedInBy, photo_count: photos },
      lines, amounts, techs, names, tags: await itemTagsIn(c, lines.flatMap((l: { id: string; item_id?: string | null }) => [l.item_id, l.id])), setup: await setupIn(c, j.job.branch_id, "job_card") };
  });
}

export async function receiptPrint(ctx: Ctx, receiptId: string) {
  return withTx(ctx, async (c) => {
    const r = (await c.query(
      `SELECT r.*, pm.name method_name, (SELECT name_en FROM lookup_value WHERE list = 'card_type' AND code = r.card_type) card_type_name, c.customer_type, c.title, c.first_name, c.last_name, c.company_name, c.name_ar customer_name_ar, c.mobile, c.trn customer_trn,
              j.doc_no job_no
         FROM receipt r JOIN customer c ON c.id = r.customer_id LEFT JOIN payment_method pm ON pm.code = r.method LEFT JOIN job_card j ON j.id = r.job_card_id
        WHERE r.id = $1`, [receiptId])).rows[0];
    if (!r) throw notFound("Receipt");
    assertCan(ctx, "invoices", "view", r.branch_id);
    const allocations = (await c.query(
      `SELECT i.doc_no, ra.amount, ra.reversed FROM receipt_allocation ra JOIN sales_invoice i ON i.id = ra.invoice_id WHERE ra.receipt_id = $1 ORDER BY ra.at`, [receiptId])).rows;
    return { r, allocations, setup: await setupIn(c, r.branch_id, "receipt") };
  });
}
