/**
 * Client, 7 Dec: "stock is not showing anywhere while stock transit". Once a transfer order is dispatched the parts
 * leave the supplying branch's on hand, and until now they showed nowhere until the receiving branch booked them in.
 * In transit at a branch = what has been dispatched to it and not received yet: the whole dispatched quantity while
 * the transfer is on its way, and any short or damaged quantity left in transit on receipt (the ledger keeps both in
 * Stock in transit, account 1320). Display only: on hand, committed and free do not change.
 */
const transitLines = (where: string) =>
  `SELECT tl.item_id, t.to_branch_id, t.from_branch_id, t.id transfer_id,
          CASE WHEN t.status = 'dispatched' THEN tl.dispatched_qty - tl.received_qty ELSE tl.short_qty END qty
     FROM transfer_line tl JOIN transfer t ON t.id = tl.transfer_id
    WHERE (t.status = 'dispatched' OR (t.status = 'received' AND tl.short_qty > 0)) ${where}`;

/** Quantity of an item in transit to a branch (coming in from another branch). */
export const inTransitSql = (item: string, branch: string) =>
  `coalesce((SELECT sum(x.qty) FROM (${transitLines(`AND tl.item_id = ${item} AND t.to_branch_id = ${branch}`)}) x), 0)`;
