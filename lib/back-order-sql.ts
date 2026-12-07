/**
 * Client, 7 Dec: "the required quantity of the part should be displayed as Back Ordered at the respective location".
 * Back ordered at a branch = what approved job work still waits for (the active commitments' back-ordered
 * quantity, made when the customer approves the quotation) plus what confirmed trade sales orders still have to
 * deliver beyond the branch's free stock. Display only: nothing is booked by this.
 */
export const jobBackOrderSql = (item: string, branch: string) =>
  `coalesce((SELECT sum(sc.back_ordered) FROM stock_commitment sc WHERE sc.item_id = ${item} AND sc.branch_id = ${branch} AND sc.status = 'active'), 0)`;
export const salesOpenSql = (item: string, branch: string) =>
  `coalesce((SELECT sum(sol.qty - sol.delivered_qty) FROM sales_order_line sol JOIN sales_order so ON so.id = sol.order_id
              WHERE sol.item_id = ${item} AND so.branch_id = ${branch} AND so.status IN ('confirmed','partly_delivered')), 0)`;
export const backOrderedSql = (item: string, branch: string, free: string) =>
  `(${jobBackOrderSql(item, branch)} + greatest(${salesOpenSql(item, branch)} - greatest(${free}, 0), 0))`;
