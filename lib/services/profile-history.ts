import { Ctx, assertCan, canAnywhere, canSee } from "../access";
import { withTx } from "../db";
import { notFound } from "../errors";
import { docLinks } from "./doc-links";
import { D, Decimal } from "../money";
import { backOrderedSql, openDemandSql } from "../back-order-sql";
import { inTransitSql } from "../in-transit-sql";

/** One row of a profile's transaction history; href opens the transaction itself. */
export type HistoryRow = { kind: string; doc_no: string; date: string; status: string | null; amount: string | null; branch: string; href: string; note?: string | null;
  /** Client, 7 Dec: the customer or supplier the note starts with, and its profile. */
  party?: { text: string; href: string } | null };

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
              coalesce(sb.on_hand,0) - coalesce(sb.committed,0) - coalesce(sb.reserved,0) free, coalesce(oo.q,0) on_order,
              ${backOrderedSql("$1::uuid", "b.id", "coalesce(sb.on_hand,0) - coalesce(sb.committed,0) - coalesce(sb.reserved,0)")} back_ordered,
              ${inTransitSql("$1::uuid", "b.id")} in_transit
         FROM branch b LEFT JOIN stock_balance sb ON sb.branch_id = b.id AND sb.item_id = $1
         LEFT JOIN (SELECT p.branch_id, sum(pl.qty - pl.received_qty) q FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id
                     WHERE pl.item_id = $1 AND p.status IN ('approved','partly_received') GROUP BY p.branch_id) oo ON oo.branch_id = b.id
        WHERE b.active AND (sb.item_id IS NOT NULL OR coalesce(oo.q,0) > 0 OR ${openDemandSql("$1::uuid", "b.id")} > 0 OR ${inTransitSql("$1::uuid", "b.id")} > 0) ORDER BY b.code`, [itemId])).rows;
    // Client, 7 Dec: the transfer orders behind the In transit quantity (dispatched, not received yet, or short on receipt).
    const inTransit = (await c.query(
      `SELECT t.id, t.doc_no, fb.code from_code, tb.code to_code, t.status,
              (SELECT max(e.at) FROM transfer_event e WHERE e.transfer_id = t.id AND e.status = 'dispatched') dispatched_at,
              sum(CASE WHEN t.status = 'dispatched' THEN tl.dispatched_qty - tl.received_qty ELSE tl.short_qty END) qty,
              string_agg(DISTINCT tl.short_reason, ', ') FILTER (WHERE t.status = 'received' AND tl.short_qty > 0) short_reason
         FROM transfer_line tl JOIN transfer t ON t.id = tl.transfer_id JOIN branch fb ON fb.id = t.from_branch_id JOIN branch tb ON tb.id = t.to_branch_id
        WHERE tl.item_id = $1 AND (t.status = 'dispatched' OR (t.status = 'received' AND tl.short_qty > 0))
        GROUP BY t.id, fb.code, tb.code ORDER BY t.created_at`, [itemId])).rows;
    const onOrder = (await c.query(
      `SELECT p.id, p.doc_no, b.code branch, s.name_en supplier, p.supplier_id, p.delivery_date, sum(pl.qty - pl.received_qty) qty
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
        docs.push({ kind: r.kind, doc_no: r.doc_no, date: day(r.dt), status: r.status, amount: r.amount == null ? null : String(r.amount), branch: r.branch, href: r.href, note: r.note,
          party: r.party_name && r.party_href && (!r.party_href.startsWith("/customers/") || canAnywhere(ctx, "customers", "view")) ? { text: r.party_name, href: r.party_href } : null });
    };
    await add(canAnywhere(ctx, "purchasing", "view"),
      `SELECT 'Purchase order' kind, p.doc_no, p.created_at::date dt, p.status, ${cost ? "sum(pl.net_amount)" : "NULL::numeric"} amount, b.code branch, '/purchasing/' || p.id href,
              s.name_en || ' · qty ' || trim(to_char(sum(pl.qty), 'FM999999990.###')) note, s.name_en party_name, '/purchasing/suppliers/' || s.id party_href
         FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id JOIN branch b ON b.id = p.branch_id JOIN supplier s ON s.id = p.supplier_id
        WHERE pl.item_id = $1 GROUP BY p.id, b.code, s.name_en, s.id ORDER BY p.created_at DESC LIMIT 200`);
    await add(canAnywhere(ctx, "purchasing", "view") || canAnywhere(ctx, "accounting", "view"),
      `SELECT 'Purchase invoice' kind, sb.doc_no, sb.invoice_date dt, sb.status, ${cost ? "sum(bl.net_amount)" : "NULL::numeric"} amount, b.code branch, '/purchasing/bills/' || sb.id href,
              s.name_en || ' · qty ' || trim(to_char(sum(bl.qty), 'FM999999990.###')) note, s.name_en party_name, '/purchasing/suppliers/' || s.id party_href
         FROM supplier_bill_line bl JOIN grn_line gl ON gl.id = bl.grn_line_id JOIN supplier_bill sb ON sb.id = bl.bill_id JOIN branch b ON b.id = sb.branch_id JOIN supplier s ON s.id = sb.supplier_id
        WHERE gl.item_id = $1 GROUP BY sb.id, b.code, s.name_en, s.id ORDER BY sb.invoice_date DESC LIMIT 200`);
    await add(canAnywhere(ctx, "invoices", "view"),
      `SELECT 'Sales invoice' kind, i.doc_no, i.doc_date dt, NULL status, ${prices ? "sum(il.taxable_amount)" : "NULL::numeric"} amount, b.code branch, '/invoices/' || i.id href,
              i.bill_to_name || ' · qty ' || trim(to_char(sum(il.qty), 'FM999999990.###')) note, i.bill_to_name party_name, '/customers/' || i.customer_id party_href
         FROM sales_invoice_line il JOIN sales_invoice i ON i.id = il.invoice_id JOIN branch b ON b.id = i.branch_id
        WHERE il.item_id = $1 GROUP BY i.id, b.code ORDER BY i.doc_date DESC LIMIT 200`);
    await add(canAnywhere(ctx, "customers", "view") || canAnywhere(ctx, "jobs", "view"),
      `SELECT DISTINCT ON (q.id) 'Quotation' kind, q.doc_no, q.doc_date dt, q.status, NULL::numeric amount, b.code branch, '/quotations/' || q.id href, NULL note
         FROM quotation_line ql JOIN job_line jl ON jl.id = ql.job_line_id JOIN quotation q ON q.id = ql.quotation_id JOIN branch b ON b.id = q.branch_id
        WHERE jl.item_id = $1 ORDER BY q.id LIMIT 200`);
    docs.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const links = await docLinks(c, ctx, moves.map((m) => m.doc_ref));
    return { item, stock, onOrder, inTransit, moves: moves.map((m) => ({ ...m, href: (m.job_id ? `/jobs/${m.job_id}` : null) ?? links[m.doc_ref] ?? null })), docs, cost };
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

/**
 * Client, 7 Dec: sort any list of rows by a column (numbers as numbers, blanks last), for the profiles and reports.
 * `numeric` names the columns compared as numbers.
 */
export function sortRows<T extends Record<string, unknown>>(rows: T[], by: string | undefined, dir: string | undefined, allowed: readonly string[], numeric: readonly string[] = []) {
  if (!by || !allowed.includes(by)) return rows;
  const sign = dir === "asc" ? 1 : -1;
  const val = (r: T) => { const v = r[by]; if (v == null || v === "") return null; if (numeric.includes(by)) { const n = Number(v); return Number.isFinite(n) ? n : null; } return v instanceof Date ? v.toISOString() : String(v); };
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true })) * sign;
  });
}

/** One row of an item's related transactions (client, 7 Dec). */
export type RelatedRow = { kind: string; doc_no: string; href: string | null; date: string; branch: string; status: string | null; qty_in: string | null; qty_out: string | null; amount: string | null; note: string | null; by: string | null; party?: { text: string; href: string } | null };
export const RELATED_SORTS = ["kind", "doc_no", "date", "branch", "status", "qty_in", "qty_out", "amount", "note", "by"] as const;

/**
 * Client, 7 Dec: "Instead of Inwards, Orders, Quotations and Invoices in separate sections, one Related Transactions list
 * with a filter." Stock movements (inward and outward) and the documents that list the item, in one list, newest first.
 */
export function relatedTransactions(p: { moves: { at: string | Date; move_type: string; doc_ref: string; href: string | null; job_no?: string | null; branch: string; qty_in: string | number; qty_out: string | number; unit_cost?: string | number | null; full_name?: string | null }[]; docs: HistoryRow[] }, labelOf: (s: string) => string): RelatedRow[] {
  const rows: RelatedRow[] = [];
  for (const m of p.moves) {
    const qin = Number(m.qty_in), qout = Number(m.qty_out);
    rows.push({ kind: `${qin > 0 ? "Inward" : "Outward"}: ${labelOf(m.move_type)}`, doc_no: m.job_no ?? m.doc_ref, href: m.href, date: new Date(m.at).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" }), branch: m.branch, status: null,
      qty_in: qin > 0 ? String(m.qty_in) : null, qty_out: qout > 0 ? String(m.qty_out) : null,
      amount: m.unit_cost == null ? null : String(Math.round(Number(m.unit_cost) * (qin || qout) * 100) / 100), note: null, by: m.full_name ?? null });
  }
  for (const d of p.docs) rows.push({ kind: d.kind, doc_no: d.doc_no, href: d.href, date: d.date, branch: d.branch, status: d.status, qty_in: null, qty_out: null, amount: d.amount, note: d.note ?? null, by: null, party: d.party ?? null });
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/**
 * Client, 7 Dec: the vendor (supplier) profile, with the same features as the customer profile: Finance (balance Dr/Cr,
 * open and overdue bills, advances not used yet, on order and received-not-billed), transactions with a filter, and the
 * items purchased with their quantities and purchase values. From the user's branches; money needs the cost permission.
 */
export async function supplierProfile(ctx: Ctx, supplierId: string) {
  if (!canAnywhere(ctx, "purchasing", "view") && !canAnywhere(ctx, "accounting", "view")) assertCan(ctx, "purchasing", "view");
  const cost = canSee(ctx, "purchase_cost");
  return withTx(ctx, async (c) => {
    const s = (await c.query(`SELECT s.*, (SELECT name FROM country WHERE code = s.country_code) country FROM supplier s WHERE s.id = $1`, [supplierId])).rows[0];
    if (!s) throw notFound("Supplier");
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
    const tx: HistoryRow[] = [];
    const push = (rows: Record<string, unknown>[]) => { for (const r of rows) tx.push({ kind: String(r.kind), doc_no: String(r.doc_no), date: day(r.dt), status: (r.status as string) ?? null, amount: cost && r.amount != null ? String(r.amount) : null, branch: String(r.branch), href: String(r.href), note: (r.note as string) ?? null }); };
    push((await c.query(
      `SELECT 'Purchase order' kind, p.doc_no, p.doc_date dt, p.status, p.grand_total amount, b.code branch, '/purchasing/' || p.id href, p.note
         FROM purchase_order p JOIN branch b ON b.id = p.branch_id WHERE p.supplier_id = $1 ORDER BY p.doc_date DESC LIMIT 500`, [supplierId])).rows);
    push((await c.query(
      `SELECT 'Goods received' kind, g.doc_no, (g.received_at AT TIME ZONE 'Asia/Dubai')::date dt, NULL status, (SELECT sum(gl.value) FROM grn_line gl WHERE gl.grn_id = g.id) amount,
              b.code branch, CASE WHEN g.po_id IS NULL THEN '/stock' ELSE '/purchasing/' || g.po_id END href, concat_ws(' · ', po.doc_no, g.delivery_note) note
         FROM grn g JOIN branch b ON b.id = g.branch_id LEFT JOIN purchase_order po ON po.id = g.po_id WHERE g.supplier_id = $1 ORDER BY g.received_at DESC LIMIT 500`, [supplierId])).rows);
    push((await c.query(
      `SELECT 'Purchase invoice' kind, sb.doc_no, sb.invoice_date dt, CASE WHEN sb.status = 'posted' AND sb.grand_total - sb.paid_amount <= 0 THEN 'paid' ELSE sb.status END status,
              sb.grand_total amount, b.code branch, '/purchasing/bills/' || sb.id href, 'Their invoice ' || sb.supplier_invoice_no note
         FROM supplier_bill sb JOIN branch b ON b.id = sb.branch_id WHERE sb.supplier_id = $1 ORDER BY sb.invoice_date DESC LIMIT 500`, [supplierId])).rows);
    push((await c.query(
      `SELECT CASE WHEN sp.po_id IS NOT NULL THEN 'Advance' ELSE 'Payment' END kind, sp.doc_no, sp.doc_date dt, CASE WHEN sp.method = 'cheque' THEN coalesce(sp.cheque_status, 'issued') ELSE NULL END status,
              sp.amount, b.code branch, '/accounts/payables/payments' href, concat_ws(' · ', CASE sp.method WHEN 'bank_transfer' THEN 'Bank transfer' WHEN 'cheque' THEN 'Cheque ' || sp.cheque_no ELSE 'Cash' END, sp.reference, po.doc_no) note
         FROM supplier_payment sp JOIN branch b ON b.id = sp.branch_id LEFT JOIN purchase_order po ON po.id = sp.po_id WHERE sp.supplier_id = $1 ORDER BY sp.doc_date DESC LIMIT 500`, [supplierId])).rows);
    tx.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    // Items purchased: what was received from this supplier, part by part.
    const items = (await c.query(
      `SELECT gl.item_id id, coalesce(it.part_no, 'Non-stock') part_no, coalesce(it.description, gl.dsc) description, coalesce(it.brand, '') brand,
              sum(gl.qty) qty, ${cost ? "sum(gl.value)" : "NULL::numeric"} value, count(DISTINCT g.id)::int receipts,
              ${cost ? "(array_agg(gl.unit_cost ORDER BY g.received_at DESC))[1]" : "NULL::numeric"} last_price, max((g.received_at AT TIME ZONE 'Asia/Dubai')::date) last_date
         FROM (SELECT x.*, CASE WHEN x.item_id IS NULL THEN coalesce(x.description, 'Non-stock') END dsc FROM grn_line x) gl JOIN grn g ON g.id = gl.grn_id LEFT JOIN item it ON it.id = gl.item_id
        WHERE g.supplier_id = $1 GROUP BY gl.item_id, it.part_no, it.description, it.brand, gl.dsc
        ORDER BY 2`, [supplierId])).rows.map((r) => ({ ...r, last_date: day(r.last_date) }));
    // Finance.
    const bal = D((await c.query(
      `SELECT coalesce(sum(l.credit - l.debit), 0) v FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.supplier_id = $1 AND a.sub_type = 'payable'`, [supplierId])).rows[0].v);
    const bills = (await c.query(
      `SELECT count(*) FILTER (WHERE grand_total - paid_amount > 0)::int n, coalesce(sum(grand_total - paid_amount) FILTER (WHERE grand_total - paid_amount > 0), 0) open,
              coalesce(sum(grand_total - paid_amount) FILTER (WHERE grand_total - paid_amount > 0 AND due_date < $2), 0) overdue
         FROM supplier_bill WHERE supplier_id = $1 AND status = 'posted'`, [supplierId, today])).rows[0];
    const adv = D((await c.query("SELECT coalesce(sum(on_account), 0) v FROM supplier_payment WHERE supplier_id = $1", [supplierId])).rows[0].v);
    const onOrder = D((await c.query(
      `SELECT coalesce(sum((pl.qty - pl.received_qty) / nullif(pl.qty, 0) * pl.line_total), 0) v FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id
        WHERE p.supplier_id = $1 AND p.status IN ('approved','partly_received') AND pl.qty > pl.received_qty`, [supplierId])).rows[0].v);
    const unbilled = D((await c.query(
      `SELECT coalesce(sum((gl.qty - gl.billed_qty - gl.returned_qty) * gl.unit_cost), 0) v FROM grn_line gl JOIN grn g ON g.id = gl.grn_id
        WHERE g.supplier_id = $1 AND gl.qty - gl.billed_qty - gl.returned_qty > 0`, [supplierId])).rows[0].v);
    const finance = cost ? { balance: bal.abs(), side: bal.gt(0) ? "Cr" : bal.lt(0) ? "Dr" : "", openBills: D(bills.open), openCount: bills.n as number, overdue: D(bills.overdue), advances: adv, onOrder, unbilled,
      creditLimit: s.credit_limit, terms: Number(s.payment_terms_days ?? 0) } : null;
    return { supplier: s, tx, items, finance, cost };
  });
}
export const ITEM_SORTS = ["part_no", "description", "brand", "qty", "value", "receipts", "last_price", "last_date"] as const;
