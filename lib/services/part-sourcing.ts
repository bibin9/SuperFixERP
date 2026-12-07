import { Ctx, can, canSee } from "../access";
import { withTx } from "../db";
import { forbidden, invalid, notFound } from "../errors";
import { D, parseDec } from "../money";
import { optStr } from "../validate";
import { audit } from "./audit";
import { newPo, insertPoLine, submitPoIn } from "./purchasing";
import { requestFromBranch } from "./stock-ops";
import { headOfficeLimit } from "./workflow";

/**
 * Parts first, technician second (UAT, 2 Dec). A part the branch does not have is found on the job card itself:
 * other branches' free stock with a transfer request, or, when no branch has it, a purchase order from the same
 * popup. Above the head-office limit the order goes to Procurement for approval; at or below it the branch orders.
 */

export type LineSourcing = {
  commitmentId: string; itemId: string; partNo: string; short: string;
  /** What is being done about it already, in plain words, or null when nothing is. */
  status: string | null; sourceType: string | null; sourceRef: string | null; sourceId: string | null;
  elsewhere: { branch_id: string; code: string; name: string; free: string }[];
  supplierId: string | null; unitCost: string | null;
  /** UAT, 4 Dec: the order for this part, so it is finished (priced, saved, received) in the job card's popup. */
  po: { id: string; docNo: string; status: string; supplier: string | null; lineId: string | null; qty: string; unitPrice: string | null; toReceive: string } | null;
};

/** Every back-ordered part line of a job, with the other branches that have it and what is under way. */
export async function jobSourcing(ctx: Ctx, jobId: string) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT id, branch_id FROM job_card WHERE id = $1", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    if (!can(ctx, "jobs", "view", j.branch_id) && !can(ctx, "stock", "view", j.branch_id)) {
      // Client, 5 Dec: a technician opens the job card of a job they work on (as getJob allows), read-only:
      // costs and the order/transfer/receive buttons still follow their own permissions below.
      if (!can(ctx, "workshop", "view", j.branch_id)) throw forbidden();
      const mine = await c.query("SELECT 1 FROM job_line l WHERE l.job_card_id = $1 AND (l.technician_id = $2 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $2))", [jobId, ctx.userId]);
      if (!mine.rowCount) throw forbidden();
    }
    const rows = (await c.query(
      `SELECT sc.id commitment_id, sc.job_line_id, sc.item_id, sc.back_ordered, sc.source_type, sc.source_ref, sc.expected_date, i.part_no, i.preferred_supplier_id,
              (SELECT avg_cost FROM stock_balance WHERE item_id = sc.item_id AND branch_id = sc.branch_id) avg_cost,
              t.id transfer_id, t.status transfer_status, fb.code transfer_from,
              p.id po_id, p.status po_status, s.name_en supplier_name, pl.id po_line_id, pl.qty po_qty, pl.unit_price po_price, pl.received_qty po_received,
              (SELECT step_name FROM approval_task at JOIN approval_request ar ON ar.id = at.request_id
                WHERE ar.doc_type = 'purchase_order' AND ar.doc_id = p.id AND at.status = 'pending' ORDER BY at.created_at DESC LIMIT 1) po_waiting
         FROM stock_commitment sc JOIN job_line l ON l.id = sc.job_line_id JOIN item i ON i.id = sc.item_id
         LEFT JOIN transfer t ON sc.source_type = 'transfer' AND t.doc_no = sc.source_ref LEFT JOIN branch fb ON fb.id = t.from_branch_id
         LEFT JOIN purchase_order p ON sc.source_type = 'po' AND p.doc_no = sc.source_ref AND p.branch_id = sc.branch_id LEFT JOIN supplier s ON s.id = p.supplier_id
         LEFT JOIN po_line pl ON pl.po_id = p.id AND pl.job_line_id = sc.job_line_id
        WHERE l.job_card_id = $1 AND sc.status = 'active' AND sc.back_ordered > 0 AND NOT l.removed`, [jobId])).rows;
    const items = [...new Set(rows.map((r) => r.item_id))];
    const free = items.length ? (await c.query(
      `SELECT sb.item_id, sb.branch_id, b.code, b.name_en name, (sb.on_hand - sb.committed - sb.reserved)::text free
         FROM stock_balance sb JOIN branch b ON b.id = sb.branch_id
        WHERE sb.item_id = ANY($1::uuid[]) AND sb.branch_id <> $2 AND b.active AND sb.on_hand - sb.committed - sb.reserved > 0
        ORDER BY sb.on_hand - sb.committed - sb.reserved DESC`, [items, j.branch_id])).rows : [];
    const seeCost = canSee(ctx, "purchase_cost", j.branch_id);
    const lines: Record<string, LineSourcing> = {};
    for (const r of rows) {
      let status: string | null = null;
      if (r.source_type === "transfer") {
        status = ({ requested: `Transfer ${r.source_ref} asked from ${r.transfer_from}: waiting for approval`, approved: `Transfer ${r.source_ref}: ${r.transfer_from} is picking the part`,
          dispatched: `Transfer ${r.source_ref}: on the way from ${r.transfer_from}. Receive it when it arrives`, received: `Transfer ${r.source_ref} received` } as Record<string, string>)[r.transfer_status]
          ?? `Transfer ${r.source_ref} (${r.transfer_status ?? "unknown"})`;
      } else if (r.source_type === "po") {
        status = r.po_status === "pending_approval" ? `Purchase order ${r.source_ref} waiting for approval${r.po_waiting ? `: ${r.po_waiting}` : ""}`
          : r.po_status === "approved" ? `Purchase order ${r.source_ref} placed with ${r.supplier_name}. Receive the part when it arrives`
          : r.po_status === "draft" ? `Purchase order ${r.source_ref} is a draft: put in the price and save it below`
          : `Purchase order ${r.source_ref} (${r.po_status ?? "unknown"})`;
      } else if (r.source_ref) status = `Being sourced: ${r.source_ref}`;
      lines[r.job_line_id] = {
        commitmentId: r.commitment_id, itemId: r.item_id, partNo: r.part_no, short: D(r.back_ordered).toString(),
        status, sourceType: r.source_type, sourceRef: r.source_ref, sourceId: r.transfer_id ?? r.po_id ?? null,
        elsewhere: free.filter((f) => f.item_id === r.item_id),
        supplierId: r.preferred_supplier_id, unitCost: seeCost && r.avg_cost != null ? D(r.avg_cost).toFixed(2) : null,
        po: r.po_id ? { id: r.po_id, docNo: r.source_ref, status: r.po_status, supplier: r.supplier_name, lineId: r.po_line_id,
          qty: D(r.po_qty ?? 0).toString(), unitPrice: seeCost && r.po_price != null ? D(r.po_price).toFixed(2) : null,
          toReceive: D(r.po_qty ?? 0).minus(r.po_received ?? 0).toString() } : null,
      };
    }
    const suppliers = Object.keys(lines).length && can(ctx, "purchasing", "create", j.branch_id)
      ? (await c.query("SELECT id, name_en FROM supplier WHERE active ORDER BY name_en")).rows as { id: string; name_en: string }[] : [];
    return { lines, limit: await headOfficeLimit(c, j.branch_id), suppliers, seeCost,
      canTransfer: can(ctx, "stock", "create", j.branch_id), canOrder: can(ctx, "purchasing", "create", j.branch_id),
      canReceive: can(ctx, "stock", "create", j.branch_id) || can(ctx, "purchasing", "edit", j.branch_id) };
  });
}

async function commitmentOf(ctx: Ctx, lineId: string) {
  return withTx(ctx, async (c) => (await c.query(
    "SELECT sc.id, sc.branch_id FROM stock_commitment sc WHERE sc.job_line_id = $1 AND sc.status = 'active' AND sc.back_ordered > 0", [lineId])).rows[0]);
}

/** Transfer request to the branch that has the part, linked to the job line (it is issued to the job on arrival). */
export async function requestPartFromBranch(ctx: Ctx, lineId: string, fromBranchId: string) {
  const sc = await commitmentOf(ctx, lineId);
  if (!sc) throw invalid("This part is not short any more.");
  return requestFromBranch(ctx, sc.id, fromBranchId);
}

/**
 * No branch has it: a purchase order to the supplier for the short quantity, submitted at once. Above the
 * head-office limit it waits for Procurement; at or below it the branch's own rules apply (usually approved).
 */
export async function orderPartForLine(ctx: Ctx, lineId: string, f: { supplier_id?: unknown; unit_price?: unknown; delivery_date?: unknown }) {
  return withTx(ctx, async (c) => {
    const sc = (await c.query(
      `SELECT sc.*, i.preferred_supplier_id, j.doc_no job_no FROM stock_commitment sc JOIN item i ON i.id = sc.item_id
         JOIN job_line l ON l.id = sc.job_line_id JOIN job_card j ON j.id = l.job_card_id
        WHERE sc.job_line_id = $1 AND sc.status = 'active' FOR UPDATE OF sc`, [lineId])).rows[0];
    if (!sc || D(sc.back_ordered).lte(0)) throw invalid("This part is not short any more.");
    if (!can(ctx, "purchasing", "create", sc.branch_id)) throw forbidden();
    if (sc.source_ref) throw invalid(`Already being sourced by ${sc.source_ref}.`);
    const sup = optStr(f.supplier_id) ?? sc.preferred_supplier_id;
    if (!sup) throw invalid("Choose the supplier.");
    // The cost: what the user typed (if they may see costs), else this branch's average, else the last price paid anywhere.
    const known = (await c.query(
      `SELECT coalesce(nullif((SELECT avg_cost FROM stock_balance WHERE item_id = $1 AND branch_id = $2), 0),
                       (SELECT max(avg_cost) FROM stock_balance WHERE item_id = $1 AND avg_cost > 0),
                       (SELECT pl.unit_price FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id WHERE pl.item_id = $1 AND p.status <> 'cancelled' AND pl.unit_price > 0 ORDER BY p.created_at DESC LIMIT 1), 0) c`,
      [sc.item_id, sc.branch_id])).rows[0].c;
    const price = optStr(f.unit_price) && canSee(ctx, "purchase_cost", sc.branch_id) ? parseDec(f.unit_price, "Unit price", { min: 0, dp: 4 }) : D(known);
    const po = await newPo(c, { ...ctx, currentBranchId: sc.branch_id }, sc.branch_id, sup, { note: `For job ${sc.job_no}`, delivery_date: optStr(f.delivery_date) });
    await insertPoLine(c, { id: po.id, branch_id: sc.branch_id }, { item_id: sc.item_id, qty: sc.back_ordered, unit_price: price.toFixed(4), job_line_id: lineId });
    await c.query("UPDATE stock_commitment SET source_type = 'po', source_ref = $2 WHERE id = $1", [sc.id, po.docNo]);
    if (price.lte(0)) {
      // No cost known yet: the order stays a draft for Procurement to price and submit (nothing is ordered at AED 0).
      await audit(c, ctx, "job_line", lineId, "part_ordered", { po: po.docNo, draft: true }, sc.branch_id);
      return { id: po.id, docNo: po.docNo, status: "draft" as const, headOffice: true };
    }
    const status = await submitPoIn(c, ctx, po.id);
    const total = (await c.query("SELECT grand_total FROM purchase_order WHERE id = $1", [po.id])).rows[0].grand_total;
    const limit = await headOfficeLimit(c, sc.branch_id);
    const headOffice = status !== "approved" && limit !== null && D(total).gt(limit);
    await audit(c, ctx, "job_line", lineId, "part_ordered", { po: po.docNo, total, head_office: headOffice }, sc.branch_id);
    return { id: po.id, docNo: po.docNo, status, headOffice };
  });
}
