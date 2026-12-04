import { Ctx, assertCan, canAnywhere, canSee } from "../access";
import { withTx } from "../db";
import { notFound } from "../errors";
import { docLinks } from "./doc-links";
import { D, Decimal } from "../money";

/** One row of a profile's transaction history; href opens the transaction itself. */
export type HistoryRow = { kind: string; doc_no: string; date: string; status: string | null; amount: string | null; branch: string; href: string; note?: string | null };

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : "");

/**
 * Customer profile, client list 4 Dec: every transaction of the customer (enquiries, quotations, job cards, trade
 * orders and delivery notes as fulfilments, invoices, credit notes, receipts and refunds), newest first, from the
 * user's branches (row security). Amounts only for people who may see selling prices; money documents only with
 * invoice access.
 */
export async function customerTransactions(ctx: Ctx, customerId: string): Promise<HistoryRow[]> {
  assertCan(ctx, "customers", "view");
  const prices = canSee(ctx, "selling_price");
  const money = canAnywhere(ctx, "invoices", "view");
  const jobs = canAnywhere(ctx, "jobs", "view") || canAnywhere(ctx, "workshop", "view");
  return withTx(ctx, async (c) => {
    if (!(await c.query("SELECT 1 FROM customer WHERE id = $1", [customerId])).rowCount) throw notFound("Customer");
    const parts: string[] = [
      `SELECT 'Enquiry' kind, e.doc_no, e.doc_date::date dt, e.status, NULL::numeric amount, b.code branch, '/enquiries/' || e.id href, e.service_asked note, e.created_at ts
         FROM enquiry e JOIN branch b ON b.id = e.branch_id WHERE e.customer_id = $1 AND e.doc_no NOT LIKE 'LEGACY-%'`,
      `SELECT 'Quotation', q.doc_no, q.doc_date::date, q.status, ${prices ? "q.grand_total" : "NULL::numeric"}, b.code, '/quotations/' || q.id, NULL, q.created_at
         FROM quotation q JOIN enquiry e ON e.id = q.enquiry_id JOIN branch b ON b.id = q.branch_id WHERE e.customer_id = $1`,
    ];
    if (jobs) parts.push(
      `SELECT 'Job card', j.doc_no, j.doc_date::date, j.status, NULL::numeric, b.code, '/jobs/' || j.id, concat_ws(' ', v.plate_code, v.plate_number), j.created_at
         FROM job_card j JOIN branch b ON b.id = j.branch_id LEFT JOIN vehicle v ON v.id = j.vehicle_id WHERE j.customer_id = $1`);
    if (money) parts.push(
      `SELECT 'Trade order', o.doc_no, o.created_at::date, o.status, ${prices ? "o.grand_total" : "NULL::numeric"}, b.code, '/billing/trade/' || o.id, o.customer_ref, o.created_at
         FROM sales_order o JOIN branch b ON b.id = o.branch_id WHERE o.customer_id = $1`,
      `SELECT 'Delivery note', d.doc_no, d.delivered_at::date, 'delivered', NULL::numeric, b.code, '/print/delivery-note/' || d.id, o.doc_no, d.delivered_at
         FROM delivery_note d JOIN sales_order o ON o.id = d.order_id JOIN branch b ON b.id = d.branch_id WHERE o.customer_id = $1`,
      `SELECT 'Invoice', i.doc_no, i.doc_date, CASE WHEN i.paid_amount + i.credited_amount >= i.grand_total THEN 'paid' WHEN i.paid_amount > 0 THEN 'part paid' ELSE 'open' END,
              i.grand_total, b.code, '/invoices/' || i.id, NULL, i.posted_at
         FROM sales_invoice i JOIN branch b ON b.id = i.branch_id WHERE i.customer_id = $1`,
      `SELECT 'Credit note', n.doc_no, coalesce(n.doc_date, n.created_at::date), n.status, n.grand_total, b.code, '/billing/credit-notes/' || n.id, n.reason, n.created_at
         FROM credit_note n JOIN branch b ON b.id = n.branch_id WHERE n.customer_id = $1`,
      `SELECT 'Payment', r.doc_no, r.doc_date, r.method, r.amount, b.code, '/print/receipt/' || r.id, r.reference, r.posted_at
         FROM receipt r JOIN branch b ON b.id = r.branch_id WHERE r.customer_id = $1`,
      `SELECT 'Refund', f.doc_no, f.doc_date, f.method, f.amount, b.code, '/billing/advances', f.reason, f.paid_at
         FROM customer_refund f JOIN branch b ON b.id = f.branch_id WHERE f.customer_id = $1`);
    const rows = (await c.query(`SELECT * FROM (${parts.join(" UNION ALL ")}) x ORDER BY ts DESC, doc_no DESC LIMIT 500`, [customerId])).rows;
    return rows.map((r) => ({ kind: r.kind, doc_no: r.doc_no, date: day(r.dt), status: r.status, amount: r.amount == null ? null : String(r.amount), branch: r.branch, href: r.href, note: r.note }));
  });
}

/**
 * Item profile, client list 4 Dec: the item's details, stock at every branch, every inward and outward stock
 * movement at the user's branches with the document that caused it, and the orders and invoices that list it.
 */
export async function itemProfile(ctx: Ctx, itemId: string) {
  assertCan(ctx, "stock", "view");
  const cost = canSee(ctx, "purchase_cost");
  const prices = canSee(ctx, "selling_price");
  return withTx(ctx, async (c) => {
    const item = (await c.query(
      `SELECT i.*, coalesce(lv.name_en, i.category) group_name, s.name_en supplier_name FROM item i
         LEFT JOIN lookup_value lv ON lv.list = 'item_category' AND lv.code = i.category LEFT JOIN supplier s ON s.id = i.preferred_supplier_id WHERE i.id = $1`, [itemId])).rows[0];
    if (!item) throw notFound("Item");
    // Client, 4 Dec: On order (saved purchase orders not yet received) at each branch, also where nothing is in stock yet.
    const stock = (await c.query(
      `SELECT b.id branch_id, b.code, b.name_en, coalesce(sb.on_hand,0) on_hand, coalesce(sb.committed,0) committed, coalesce(sb.reserved,0) reserved,
              coalesce(sb.on_hand,0) - coalesce(sb.committed,0) - coalesce(sb.reserved,0) free, coalesce(oo.q,0) on_order
         FROM branch b LEFT JOIN stock_balance sb ON sb.branch_id = b.id AND sb.item_id = $1
         LEFT JOIN (SELECT p.branch_id, sum(pl.qty - pl.received_qty) q FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id
                     WHERE pl.item_id = $1 AND p.status IN ('approved','partly_received') GROUP BY p.branch_id) oo ON oo.branch_id = b.id
        WHERE b.active AND (sb.item_id IS NOT NULL OR coalesce(oo.q,0) > 0) ORDER BY b.code`, [itemId])).rows;
    const onOrder = (await c.query(
      `SELECT p.id, p.doc_no, b.code branch, s.name_en supplier, p.delivery_date, sum(pl.qty - pl.received_qty) qty
         FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id JOIN branch b ON b.id = p.branch_id JOIN supplier s ON s.id = p.supplier_id
        WHERE pl.item_id = $1 AND p.status IN ('approved','partly_received') AND pl.qty > pl.received_qty
        GROUP BY p.id, b.code, s.name_en ORDER BY p.delivery_date NULLS LAST, p.created_at`, [itemId])).rows;
    const moves = (await c.query(
      `SELECT m.id, m.at, m.move_type, m.doc_ref, m.qty_in, m.qty_out, m.balance_qty, ${cost ? "m.unit_cost" : "NULL::numeric unit_cost"}, b.code branch, u.full_name, j.id job_id, j.doc_no job_no
         FROM stock_move m JOIN branch b ON b.id = m.branch_id LEFT JOIN app_user u ON u.id = m.user_id
         LEFT JOIN job_line jl ON jl.id = m.job_line_id LEFT JOIN job_card j ON j.id = jl.job_card_id
        WHERE m.item_id = $1 ORDER BY m.at DESC, m.id DESC LIMIT 500`, [itemId])).rows;
    // Documents that list the item, whether or not stock has moved yet.
    const docs: HistoryRow[] = [];
    const add = async (on: boolean, sql: string) => {
      if (!on) return;
      for (const r of (await c.query(sql, [itemId])).rows)
        docs.push({ kind: r.kind, doc_no: r.doc_no, date: day(r.dt), status: r.status, amount: r.amount == null ? null : String(r.amount), branch: r.branch, href: r.href, note: r.note });
    };
    await add(canAnywhere(ctx, "purchasing", "view"),
      `SELECT 'Purchase order' kind, p.doc_no, p.created_at::date dt, p.status, ${cost ? "sum(pl.net_amount)" : "NULL::numeric"} amount, b.code branch, '/purchasing/' || p.id href,
              s.name_en || ' · qty ' || trim(to_char(sum(pl.qty), 'FM999999990.###')) note
         FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id JOIN branch b ON b.id = p.branch_id JOIN supplier s ON s.id = p.supplier_id
        WHERE pl.item_id = $1 GROUP BY p.id, b.code, s.name_en ORDER BY p.created_at DESC LIMIT 200`);
    await add(canAnywhere(ctx, "purchasing", "view") || canAnywhere(ctx, "accounting", "view"),
      `SELECT 'Purchase invoice' kind, sb.doc_no, sb.invoice_date dt, sb.status, ${cost ? "sum(bl.net_amount)" : "NULL::numeric"} amount, b.code branch, '/purchasing/bills/' || sb.id href,
              s.name_en || ' · qty ' || trim(to_char(sum(bl.qty), 'FM999999990.###')) note
         FROM supplier_bill_line bl JOIN grn_line gl ON gl.id = bl.grn_line_id JOIN supplier_bill sb ON sb.id = bl.bill_id JOIN branch b ON b.id = sb.branch_id JOIN supplier s ON s.id = sb.supplier_id
        WHERE gl.item_id = $1 GROUP BY sb.id, b.code, s.name_en ORDER BY sb.invoice_date DESC LIMIT 200`);
    await add(canAnywhere(ctx, "invoices", "view"),
      `SELECT 'Sales invoice' kind, i.doc_no, i.doc_date dt, NULL status, ${prices ? "sum(il.taxable_amount)" : "NULL::numeric"} amount, b.code branch, '/invoices/' || i.id href,
              i.bill_to_name || ' · qty ' || trim(to_char(sum(il.qty), 'FM999999990.###')) note
         FROM sales_invoice_line il JOIN sales_invoice i ON i.id = il.invoice_id JOIN branch b ON b.id = i.branch_id
        WHERE il.item_id = $1 GROUP BY i.id, b.code ORDER BY i.doc_date DESC LIMIT 200`);
    await add(canAnywhere(ctx, "customers", "view") || canAnywhere(ctx, "jobs", "view"),
      `SELECT DISTINCT ON (q.id) 'Quotation' kind, q.doc_no, q.doc_date dt, q.status, NULL::numeric amount, b.code branch, '/quotations/' || q.id href, NULL note
         FROM quotation_line ql JOIN job_line jl ON jl.id = ql.job_line_id JOIN quotation q ON q.id = ql.quotation_id JOIN branch b ON b.id = q.branch_id
        WHERE jl.item_id = $1 ORDER BY q.id LIMIT 200`);
    docs.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const links = await docLinks(c, ctx, moves.map((m) => m.doc_ref));
    return { item, stock, onOrder, moves: moves.map((m) => ({ ...m, href: (m.job_id ? `/jobs/${m.job_id}` : null) ?? links[m.doc_ref] ?? null })), docs, cost };
  });
}

/**
 * Client, 4 Dec (Section A #5): the customer's money at a glance on the profile. Balance is what the customer owes on
 * open invoices less money held for them (deposits, overpayments, credits): Dr when they owe us, Cr when we hold more.
 * Unbilled orders is approved work on open job cards and trade orders not invoiced yet (VAT included). From the
 * user's branches; only for people who see invoices and selling prices.
 */
export async function customerFinance(ctx: Ctx, customerId: string) {
  if (!canAnywhere(ctx, "invoices", "view") || !canSee(ctx, "selling_price")) return null;
  return withTx(ctx, async (c) => {
    const cust = (await c.query("SELECT credit_limit, payment_terms_days FROM customer WHERE id = $1", [customerId])).rows[0];
    if (!cust) throw notFound("Customer");
    const open = (await c.query(
      `SELECT coalesce(sum(grand_total - paid_amount - credited_amount),0) v, count(*) FILTER (WHERE grand_total > paid_amount + credited_amount) n,
              coalesce(sum(grand_total - paid_amount - credited_amount) FILTER (WHERE due_date < current_date),0) overdue
         FROM sales_invoice WHERE customer_id = $1 AND grand_total > paid_amount + credited_amount`, [customerId])).rows[0];
    const held = (await c.query("SELECT coalesce(sum(amount - used_amount),0) v FROM customer_advance WHERE customer_id = $1", [customerId])).rows[0].v;
    // Approved job lines not on an invoice yet, priced as on the latest approved quotation line (as invoicing does).
    const jobs = (await c.query(
      `SELECT coalesce(sum(ql.line_total),0) v, count(DISTINCT j.id) n FROM job_card j JOIN job_line l ON l.job_card_id = j.id
         JOIN LATERAL (SELECT ql.line_total FROM quotation_line ql JOIN quotation q ON q.id = ql.quotation_id
                        WHERE ql.job_line_id = l.id AND ql.decision = 'approved' ORDER BY q.revision DESC LIMIT 1) ql ON true
        WHERE j.customer_id = $1 AND j.status NOT IN ('cancelled','closed') AND NOT l.removed AND l.approval_status = 'approved' AND l.warranty_claim_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM sales_invoice_line sil WHERE sil.job_line_id = l.id)`, [customerId])).rows[0];
    const trade = (await c.query(
      `SELECT coalesce(sum(round(ol.line_total * (ol.qty - ol.invoiced_qty) / ol.qty, 2)),0) v, count(DISTINCT o.id) n
         FROM sales_order o JOIN sales_order_line ol ON ol.order_id = o.id
        WHERE o.customer_id = $1 AND o.status IN ('confirmed','partly_delivered','delivered') AND ol.invoiced_qty < ol.qty`, [customerId])).rows[0];
    const balance = D(open.v).minus(held);
    return {
      balance: balance.abs().toFixed(2), side: balance.gt(0) ? "Dr" : balance.lt(0) ? "Cr" : "", openInvoices: D(open.v).toFixed(2), openCount: Number(open.n), overdue: D(open.overdue).toFixed(2),
      held: D(held).toFixed(2), unbilled: D(jobs.v).plus(trade.v).toFixed(2), unbilledJobs: D(jobs.v).toFixed(2), unbilledJobCount: Number(jobs.n),
      unbilledTrade: D(trade.v).toFixed(2), unbilledTradeCount: Number(trade.n), creditLimit: D(cust.credit_limit).toFixed(2), terms: Number(cust.payment_terms_days),
      creditLeft: Number(cust.payment_terms_days) > 0 ? D(cust.credit_limit).minus(Decimal.max(balance, 0)).minus(jobs.v).minus(trade.v).toFixed(2) : null,
    };
  });
}

/** Client, 4 Dec: the customer's transactions sorted by any column. */
export const TX_SORTS = ["kind", "doc_no", "date", "branch", "status", "amount", "note"] as const;
export function sortHistory(rows: HistoryRow[], by: string | undefined, dir: string | undefined) {
  const key = (TX_SORTS as readonly string[]).includes(by ?? "") ? (by as (typeof TX_SORTS)[number]) : null;
  if (!key) return rows;
  const sign = dir === "asc" ? 1 : -1;
  const val = (r: HistoryRow) => (key === "amount" ? (r.amount == null ? null : Number(r.amount)) : (r[key] ?? null));
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x === y) return 0;
    if (x === null || x === "") return 1; // blanks last either way
    if (y === null || y === "") return -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true })) * sign;
  });
}
