import type { PoolClient } from "pg";
import { Ctx, canAnywhere, type Screen } from "../access";

/**
 * Transaction (voucher) types, one place (client list, 4 Dec): the name each document type is shown under in the
 * global search, the screen that lists it, and how a document number opens its own screen. Used by the global
 * search, the customer profile and the item profile, so a document number always opens the same screen.
 */
export type TxType = {
  key: string;
  /** The transaction type as people say it, e.g. "Payment voucher". */
  name: string;
  /** Other words people search with for this type. */
  words?: string;
  list: string;
  screens: Screen[];
  /** SQL returning id, doc_no, href, sub for documents whose number or party matches $1 (an ILIKE pattern); and party, party_kind (c or s), party_id when sub names a customer or supplier. */
  search?: string;
  /** SQL returning doc_no, href for document numbers in $1 (text[]). */
  resolve?: string;
};

const branchOk = (col = "branch_id") => `app_branch_ok(${col})`;
const voucher = (type: string, name: string, words: string): TxType => ({
  key: `voucher_${type}`, name, words, list: "/accounts/vouchers", screens: ["accounting"],
  search: `SELECT v.id, v.doc_no, '/accounts/vouchers/' || v.id href, concat_ws(' · ', to_char(v.voucher_date, 'DD/MM/YYYY'), v.narration, 'AED ' || v.total, v.status) sub
             FROM voucher v WHERE v.voucher_type = '${type}' AND v.doc_no IS NOT NULL AND ${branchOk("v.branch_id")} AND (v.doc_no ILIKE $1 OR v.narration ILIKE $1)
            ORDER BY v.voucher_date DESC, v.doc_no DESC LIMIT 8`,
  resolve: `SELECT doc_no, '/accounts/vouchers/' || id href FROM voucher WHERE voucher_type = '${type}' AND doc_no = ANY($1)`,
});

/** Every transaction type, in the order the search shows them after the front-office documents. */
export const TX_TYPES: TxType[] = [
  { key: "enquiry", name: "Enquiry", list: "/enquiries", screens: ["customers"], resolve: "SELECT doc_no, '/enquiries/' || id href FROM enquiry WHERE doc_no = ANY($1)" },
  { key: "quotation", name: "Quotation", words: "estimate", list: "/quotations", screens: ["customers", "jobs"], resolve: "SELECT doc_no, '/quotations/' || id href FROM quotation WHERE doc_no = ANY($1)" },
  { key: "job_card", name: "Job card", words: "job order work order fulfilment", list: "/jobs", screens: ["jobs", "workshop"], resolve: "SELECT doc_no, '/jobs/' || id href FROM job_card WHERE doc_no = ANY($1)" },
  { key: "invoice", name: "Sales invoice", words: "tax invoice bill", list: "/invoices", screens: ["invoices"], resolve: "SELECT doc_no, '/invoices/' || id href FROM sales_invoice WHERE doc_no = ANY($1)" },
  {
    key: "receipt", name: "Receipt", words: "payment received customer payment collection", list: "/accounts/receivables", screens: ["invoices", "accounting"],
    search: `SELECT r.id, r.doc_no, '/print/receipt/' || r.id href, concat_ws(' · ', to_char(r.doc_date, 'DD/MM/YYYY'), concat_ws(' ', c.first_name, c.last_name, c.company_name), 'AED ' || r.amount, r.method) sub, concat_ws(' ', c.first_name, c.last_name, c.company_name) party, 'c' party_kind, c.id::text party_id
               FROM receipt r JOIN customer c ON c.id = r.customer_id WHERE ${branchOk("r.branch_id")} AND (r.doc_no ILIKE $1 OR r.reference ILIKE $1 OR concat_ws(' ', c.first_name, c.last_name, c.company_name) ILIKE $1)
              ORDER BY r.doc_date DESC, r.doc_no DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/print/receipt/' || id href FROM receipt WHERE doc_no = ANY($1)",
  },
  {
    key: "credit_note", name: "Credit note", words: "sales return", list: "/billing/credit-notes", screens: ["invoices"],
    search: `SELECT n.id, n.doc_no, '/billing/credit-notes/' || n.id href, concat_ws(' · ', to_char(n.doc_date, 'DD/MM/YYYY'), concat_ws(' ', c.first_name, c.last_name, c.company_name), 'AED ' || n.grand_total, n.status) sub, concat_ws(' ', c.first_name, c.last_name, c.company_name) party, 'c' party_kind, c.id::text party_id
               FROM credit_note n JOIN customer c ON c.id = n.customer_id WHERE n.doc_no IS NOT NULL AND ${branchOk("n.branch_id")} AND (n.doc_no ILIKE $1 OR concat_ws(' ', c.first_name, c.last_name, c.company_name) ILIKE $1)
              ORDER BY n.doc_date DESC, n.doc_no DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/billing/credit-notes/' || id href FROM credit_note WHERE doc_no = ANY($1)",
  },
  {
    key: "refund", name: "Customer refund", words: "refund advance", list: "/billing/advances", screens: ["invoices"],
    search: `SELECT r.id, r.doc_no, '/billing/advances' href, concat_ws(' · ', to_char(r.doc_date, 'DD/MM/YYYY'), concat_ws(' ', c.first_name, c.last_name, c.company_name), 'AED ' || r.amount) sub, concat_ws(' ', c.first_name, c.last_name, c.company_name) party, 'c' party_kind, c.id::text party_id
               FROM customer_refund r JOIN customer c ON c.id = r.customer_id WHERE ${branchOk("r.branch_id")} AND (r.doc_no ILIKE $1 OR concat_ws(' ', c.first_name, c.last_name, c.company_name) ILIKE $1)
              ORDER BY r.doc_date DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/billing/advances' href FROM customer_refund WHERE doc_no = ANY($1)",
  },
  {
    key: "sales_order", name: "Trade order", words: "sales order trade sale", list: "/billing/trade", screens: ["invoices"],
    search: `SELECT o.id, o.doc_no, '/billing/trade/' || o.id href, concat_ws(' · ', concat_ws(' ', c.first_name, c.last_name, c.company_name), o.status) sub, concat_ws(' ', c.first_name, c.last_name, c.company_name) party, 'c' party_kind, c.id::text party_id
               FROM sales_order o JOIN customer c ON c.id = o.customer_id WHERE ${branchOk("o.branch_id")} AND (o.doc_no ILIKE $1 OR o.customer_ref ILIKE $1 OR concat_ws(' ', c.first_name, c.last_name, c.company_name) ILIKE $1)
              ORDER BY o.created_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/billing/trade/' || id href FROM sales_order WHERE doc_no = ANY($1)",
  },
  {
    key: "delivery_note", name: "Delivery note", words: "fulfilment delivery", list: "/billing/trade", screens: ["invoices"],
    search: `SELECT d.id, d.doc_no, '/print/delivery-note/' || d.id href, concat_ws(' · ', o.doc_no, d.received_by_name, to_char(d.delivered_at, 'DD/MM/YYYY')) sub
               FROM delivery_note d JOIN sales_order o ON o.id = d.order_id WHERE ${branchOk("d.branch_id")} AND (d.doc_no ILIKE $1 OR o.doc_no ILIKE $1) ORDER BY d.delivered_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/print/delivery-note/' || id href FROM delivery_note WHERE doc_no = ANY($1)",
  },
  { key: "purchase_order", name: "Purchase order", words: "po lpo", list: "/purchasing", screens: ["purchasing"], resolve: "SELECT doc_no, '/purchasing/' || id href FROM purchase_order WHERE doc_no = ANY($1)" },
  {
    key: "grn", name: "Goods received note", words: "grn receipt of goods inward", list: "/purchasing", screens: ["purchasing", "stock"],
    search: `SELECT g.id, g.doc_no, '/purchasing/' || g.po_id href, concat_ws(' · ', s.name_en, p.doc_no, g.delivery_note, to_char(g.received_at, 'DD/MM/YYYY')) sub, s.name_en party, 's' party_kind, s.id::text party_id
               FROM grn g JOIN supplier s ON s.id = g.supplier_id JOIN purchase_order p ON p.id = g.po_id WHERE ${branchOk("g.branch_id")} AND (g.doc_no ILIKE $1 OR g.delivery_note ILIKE $1 OR s.name_en ILIKE $1)
              ORDER BY g.received_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/purchasing/' || po_id href FROM grn WHERE doc_no = ANY($1)",
  },
  {
    key: "supplier_bill", name: "Purchase invoice", words: "supplier bill supplier invoice purchase bill", list: "/purchasing/bills", screens: ["purchasing", "accounting"],
    search: `SELECT b.id, b.doc_no, '/purchasing/bills/' || b.id href, concat_ws(' · ', s.name_en, 'invoice ' || b.supplier_invoice_no, b.status) sub, s.name_en party, 's' party_kind, s.id::text party_id
               FROM supplier_bill b JOIN supplier s ON s.id = b.supplier_id WHERE ${branchOk("b.branch_id")} AND (b.doc_no ILIKE $1 OR b.supplier_invoice_no ILIKE $1 OR s.name_en ILIKE $1)
              ORDER BY b.created_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/purchasing/bills/' || id href FROM supplier_bill WHERE doc_no = ANY($1)",
  },
  {
    key: "supplier_return", name: "Purchase return", words: "return to supplier debit", list: "/purchasing", screens: ["purchasing", "stock"],
    search: `SELECT r.id, r.doc_no, '/purchasing/' || g.po_id href, concat_ws(' · ', s.name_en, 'from ' || g.doc_no, to_char(r.created_at, 'DD/MM/YYYY')) sub, s.name_en party, 's' party_kind, s.id::text party_id
               FROM supplier_return r JOIN grn g ON g.id = r.grn_id JOIN supplier s ON s.id = r.supplier_id WHERE ${branchOk("r.branch_id")} AND (r.doc_no ILIKE $1 OR s.name_en ILIKE $1)
              ORDER BY r.created_at DESC LIMIT 8`,
    resolve: "SELECT r.doc_no, '/purchasing/' || g.po_id href FROM supplier_return r JOIN grn g ON g.id = r.grn_id WHERE r.doc_no = ANY($1)",
  },
  {
    key: "supplier_payment", name: "Supplier payment", words: "payment made paid supplier pv", list: "/accounts/payables/payments", screens: ["accounting"],
    search: `SELECT p.id, p.doc_no, '/accounts/payables/payments' href, concat_ws(' · ', to_char(p.doc_date, 'DD/MM/YYYY'), s.name_en) sub, s.name_en party, 's' party_kind, s.id::text party_id
               FROM supplier_payment p JOIN supplier s ON s.id = p.supplier_id WHERE ${branchOk("p.branch_id")} AND (p.doc_no ILIKE $1 OR s.name_en ILIKE $1)
              ORDER BY p.doc_date DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/accounts/payables/payments' href FROM supplier_payment WHERE doc_no = ANY($1)",
  },
  {
    key: "supplier_claim", name: "Supplier warranty claim", words: "warranty claim", list: "/purchasing/claims", screens: ["purchasing", "stock"],
    search: `SELECT k.id, k.doc_no, '/purchasing/claims/' || k.id href, concat_ws(' · ', s.name_en, k.status) sub, s.name_en party, 's' party_kind, s.id::text party_id
               FROM supplier_claim k JOIN supplier s ON s.id = k.supplier_id WHERE ${branchOk("k.branch_id")} AND (k.doc_no ILIKE $1 OR s.name_en ILIKE $1) ORDER BY k.doc_no DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/purchasing/claims/' || id href FROM supplier_claim WHERE doc_no = ANY($1)",
  },
  {
    key: "transfer", name: "Transfer order", words: "stock transfer branch transfer", list: "/stock/transfers", screens: ["stock"],
    search: `SELECT t.id, t.doc_no, '/stock/transfers/' || t.id href, concat_ws(' · ', f.code || ' to ' || o.code, t.status) sub
               FROM transfer t JOIN branch f ON f.id = t.from_branch_id JOIN branch o ON o.id = t.to_branch_id
              WHERE (${branchOk("t.from_branch_id")} OR ${branchOk("t.to_branch_id")}) AND t.doc_no ILIKE $1 ORDER BY t.created_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/stock/transfers/' || id href FROM transfer WHERE doc_no = ANY($1)",
  },
  {
    key: "stock_adjustment", name: "Stock adjustment", words: "adjust write off", list: "/stock/adjustments", screens: ["stock"],
    search: `SELECT a.id, a.doc_no, '/stock/adjustments' href, concat_ws(' · ', to_char(a.created_at, 'DD/MM/YYYY'), a.status) sub
               FROM stock_adjustment a WHERE ${branchOk("a.branch_id")} AND a.doc_no ILIKE $1 ORDER BY a.created_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/stock/adjustments' href FROM stock_adjustment WHERE doc_no = ANY($1)",
  },
  {
    key: "stock_count", name: "Stock count", words: "physical count stock take", list: "/stock/adjustments", screens: ["stock"],
    search: `SELECT k.id, k.doc_no, '/stock/counts/' || k.id href, concat_ws(' · ', to_char(k.created_at, 'DD/MM/YYYY'), k.status) sub
               FROM stock_count k WHERE ${branchOk("k.branch_id")} AND k.doc_no ILIKE $1 ORDER BY k.created_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/stock/counts/' || id href FROM stock_count WHERE doc_no = ANY($1)",
  },
  {
    key: "petty_cash", name: "Petty cash", words: "petty cash expense", list: "/purchasing/petty-cash", screens: ["purchasing", "accounting"],
    search: `SELECT p.id, p.doc_no, '/purchasing/petty-cash' href, concat_ws(' · ', to_char(p.created_at, 'DD/MM/YYYY'), p.kind) sub
               FROM petty_cash_entry p WHERE ${branchOk("p.branch_id")} AND p.doc_no ILIKE $1 ORDER BY p.created_at DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/purchasing/petty-cash' href FROM petty_cash_entry WHERE doc_no = ANY($1)",
  },
  voucher("journal", "Journal voucher", "jv journal entry"),
  voucher("payment", "Payment voucher", "pv payment"),
  voucher("receipt", "Receipt voucher", "rv receipt"),
  voucher("contra", "Contra voucher", "contra bank cash transfer"),
  voucher("debit_note", "Debit note", "debit note"),
  voucher("credit_note", "Credit note voucher", "credit note"),
  {
    key: "journal", name: "Journal (posted entry)", words: "journal entry posting ledger", list: "/accounts/day-book", screens: ["accounting"],
    search: `SELECT j.id, j.doc_no, '/accounts/journal/' || j.id href, concat_ws(' · ', to_char(j.journal_date, 'DD/MM/YYYY'), j.narration) sub
               FROM journal j WHERE ${branchOk("j.branch_id")} AND j.doc_no ILIKE $1 ORDER BY j.journal_date DESC, j.doc_no DESC LIMIT 8`,
    resolve: "SELECT doc_no, '/accounts/journal/' || id href FROM journal WHERE doc_no = ANY($1)",
  },
];

export const seesType = (ctx: Ctx, t: TxType) => t.screens.some((s) => canAnywhere(ctx, s, "view"));

/** Transaction types whose name or words match what was typed ("payment voucher", "grn", "receipt"). */
export function typesMatching(ctx: Ctx, q: string) {
  const words = q.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  if (!words.length) return [];
  return TX_TYPES.filter((t) => seesType(ctx, t)).filter((t) => {
    const hay = `${t.name} ${t.words ?? ""}`.toLowerCase();
    return words.every((w) => hay.split(/[^a-z0-9]+/).some((x) => x.startsWith(w)));
  });
}

/** The screen each document number opens, for the numbers given (only types the user can see). */
export async function docLinks(c: PoolClient, ctx: Ctx, docNos: (string | null | undefined)[]): Promise<Record<string, string>> {
  const nos = [...new Set(docNos.filter((x): x is string => !!x))];
  const out: Record<string, string> = {};
  if (!nos.length) return out;
  for (const t of TX_TYPES) {
    if (!t.resolve || !seesType(ctx, t)) continue;
    for (const r of (await c.query(t.resolve, [nos])).rows) out[r.doc_no] ??= r.href;
  }
  return out;
}
