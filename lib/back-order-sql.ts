/**
 * Client, 7 Dec: "After saving a Quotation for an item that is out of stock ... the required quantity of the part should
 * be displayed as Back Ordered at the respective location if the stock is not available."
 * Back ordered at a branch = what approved job work still waits for (the active commitments' back-ordered quantity,
 * made when the customer approves the quotation) plus, beyond the branch's free stock, what confirmed trade sales
 * orders still need. Display only: nothing is booked or committed by this.
 */
export const jobBackOrderSql = (item: string, branch: string) =>
  `coalesce((SELECT sum(sc.back_ordered) FROM stock_commitment sc WHERE sc.item_id = ${item} AND sc.branch_id = ${branch} AND sc.status = 'active'), 0)`;
/** Confirmed trade sales orders still to deliver. */
export const salesOpenSql = (item: string, branch: string) =>
  `coalesce((SELECT sum(sol.qty - sol.delivered_qty) FROM sales_order_line sol JOIN sales_order so ON so.id = sol.order_id
              WHERE sol.item_id = ${item} AND so.branch_id = ${branch} AND so.status IN ('confirmed','partly_delivered')), 0)`;
/** Saved quotations not answered yet: workshop quotation part lines with no commitment, and trade quotations still valid. */
export const quotedOpenSql = (item: string, branch: string) =>
  `(coalesce((SELECT sum(ql.qty) FROM quotation_line ql JOIN quotation q ON q.id = ql.quotation_id JOIN job_line jl ON jl.id = ql.job_line_id
              WHERE jl.item_id = ${item} AND q.branch_id = ${branch} AND ql.decision = 'pending' AND NOT jl.removed AND ql.line_type IN ('part','consumable')
                AND q.status IN ('draft','pending_internal_approval','ready_to_send','sent','partly_approved')
                AND NOT EXISTS (SELECT 1 FROM stock_commitment qc WHERE qc.job_line_id = jl.id AND qc.status = 'active')
                AND NOT EXISTS (SELECT 1 FROM item qi WHERE qi.id = jl.item_id AND qi.item_type = 'service')), 0)
   + coalesce((SELECT sum(tl.qty) FROM sales_order_line tl JOIN sales_order tq ON tq.id = tl.order_id
              WHERE tl.item_id = ${item} AND tq.branch_id = ${branch} AND tq.status = 'quote'
                AND (tq.valid_until IS NULL OR tq.valid_until >= (now() AT TIME ZONE 'Asia/Dubai')::date)), 0))`;
/** Everything still wanted at the branch that is not committed yet: saved quotations and confirmed sales orders. */
// Client's answer, 7 Dec evening: a part shows as Back Ordered "once approved", not when the quotation is only saved.
// Saved, unanswered quotations (quotedOpenSql) are therefore not counted; approved work and confirmed sales orders are.
export const openDemandSql = (item: string, branch: string) => `(${salesOpenSql(item, branch)})`;
export const backOrderedSql = (item: string, branch: string, free: string) =>
  `(${jobBackOrderSql(item, branch)} + greatest(${openDemandSql(item, branch)} - greatest(${free}, 0), 0))`;
