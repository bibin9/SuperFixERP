import { Ctx, can, canAnywhere, canSee } from "../access";
import { withTx } from "../db";
import { forbidden, invalid, notFound } from "../errors";
import { D, parseDec } from "../money";
import { optStr, str } from "../validate";
import { audit } from "./audit";
import { newPo, insertPoLine, submitPoIn } from "./purchasing";
import { headOfficeLimit } from "./workflow";

/**
 * Client, 5 Dec: "raise a purchase order from the job card". The order is made in a side panel on the job card
 * itself, for any of the job's part, consumable and outside-work lines (not only the parts that are out of stock),
 * and each line of the job shows the orders it is on with their status and how much has arrived.
 */

/** What the job's lines are on order for: one entry per purchase order line linked to the job line. */
export type JobLinePo = { poId: string; docNo: string; status: string; supplier: string; qty: string; received: string; waiting: string | null };

/** The lines of a job that can be bought from a supplier, with what is already on order and a suggested cost. */
export type JobPoCandidate = {
  id: string; lineNo: number; description: string; lineType: string; partNo: string | null; itemId: string | null;
  approval: string; qty: string; ordered: string; open: string; shortHere: string; sourcedBy: string | null;
  supplierId: string | null; unitCost: string | null;
};

const LINE_SQL = `
  SELECT l.id, l.line_no, l.description, l.line_type, l.item_id, l.approval_status, l.qty, l.direct_cost, i.part_no, i.item_type, i.preferred_supplier_id,
         coalesce((SELECT sum(pl.qty) FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id WHERE pl.job_line_id = l.id AND p.status <> 'cancelled'), 0) ordered,
         sc.id commitment_id, coalesce(sc.back_ordered, 0) back_ordered, sc.source_type, sc.source_ref,
         coalesce(nullif((SELECT avg_cost FROM stock_balance WHERE item_id = l.item_id AND branch_id = l.branch_id), 0),
                  (SELECT max(avg_cost) FROM stock_balance WHERE item_id = l.item_id AND avg_cost > 0),
                  (SELECT pl.unit_price FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id WHERE pl.item_id = l.item_id AND p.status <> 'cancelled' AND pl.unit_price > 0 ORDER BY p.created_at DESC LIMIT 1)) known_cost
    FROM job_line l LEFT JOIN item i ON i.id = l.item_id
    LEFT JOIN stock_commitment sc ON sc.job_line_id = l.id AND sc.status = 'active'
   WHERE l.job_card_id = $1 AND NOT l.removed AND l.approval_status IN ('approved','pending')
     AND l.line_type IN ('part','consumable','outside') AND coalesce(i.item_type, '') <> 'service'
   ORDER BY l.line_no`;

/**
 * Client, 5 Dec ("Raise purchase order: no need once we raised it"): a line still needs ordering when part of it is not
 * on order yet and it is either a part short at this branch or outside work. A part in stock here needs no order.
 */
export const needsOrder = (l: JobPoCandidate) => D(l.open).gt(0) && !l.sourcedBy && (l.lineType === "outside" || D(l.shortHere).gt(0));

/** Job statuses in which parts and outside work can still be ordered for the job. */
export const JOB_PO_OPEN = ["approved", "awaiting_parts", "in_progress", "quality_check", "ready"];

/** The purchase orders of each line of a job (status shown on the line), for anyone who can see the job. */
export async function jobLinePos(ctx: Ctx, jobId: string) {
  return withTx(ctx, async (c) => {
    const rows = (await c.query(
      `SELECT pl.job_line_id, p.id po_id, p.doc_no, p.status, s.name_en supplier, pl.qty, pl.received_qty,
              (SELECT step_name FROM approval_task at JOIN approval_request ar ON ar.id = at.request_id
                WHERE ar.doc_type = 'purchase_order' AND ar.doc_id = p.id AND at.status = 'pending' ORDER BY at.created_at DESC LIMIT 1) waiting
         FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id JOIN supplier s ON s.id = p.supplier_id JOIN job_line l ON l.id = pl.job_line_id
        WHERE l.job_card_id = $1 ORDER BY p.created_at, pl.line_no`, [jobId])).rows;
    const out: Record<string, JobLinePo[]> = {};
    for (const r of rows) {
      (out[r.job_line_id] ??= []).push({ poId: r.po_id, docNo: r.doc_no, status: r.status, supplier: r.supplier,
        qty: D(r.qty).toString(), received: D(r.received_qty).toString(), waiting: r.waiting ?? null });
    }
    return out;
  });
}

/** Plain words for a line's order: "PO HQ-PO-26-00012 · Ordered · 0 of 2 received". */
export function poLineText(p: JobLinePo) {
  const st = ({ draft: "Draft, not ordered yet", pending_approval: `Waiting for approval${p.waiting ? ` (${p.waiting})` : ""}`, approved: "Ordered",
    partly_received: "Partly received", received: "Received", rejected: "Rejected", cancelled: "Cancelled" } as Record<string, string>)[p.status] ?? p.status;
  const got = ["cancelled", "rejected", "draft"].includes(p.status) ? "" : ` · ${p.received} of ${p.qty} received`;
  return `${p.docNo} · ${st}${got}`;
}

/** What the "Raise purchase order" panel offers: the job's lines that can be bought, the suppliers and the rules. */
export async function jobPoForm(ctx: Ctx, jobId: string) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT id, branch_id, status FROM job_card WHERE id = $1", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    const canOrder = can(ctx, "purchasing", "create", j.branch_id) && JOB_PO_OPEN.includes(j.status);
    if (!canOrder) return null;
    const seeCost = canSee(ctx, "purchase_cost", j.branch_id);
    const lines: JobPoCandidate[] = (await c.query(LINE_SQL, [jobId])).rows.map((r) => {
      const open = Decimal0(D(r.qty).minus(r.ordered));
      const cost = r.item_id ? r.known_cost : (D(r.direct_cost ?? 0).gt(0) ? D(r.direct_cost).div(r.qty) : null);
      return {
        id: r.id, lineNo: r.line_no, description: r.description, lineType: r.line_type, partNo: r.part_no ?? null, itemId: r.item_id ?? null,
        approval: r.approval_status, qty: D(r.qty).toString(), ordered: D(r.ordered).toString(), open: open.toString(),
        shortHere: D(r.back_ordered).toString(), sourcedBy: r.source_type === "transfer" ? r.source_ref : null,
        supplierId: r.preferred_supplier_id ?? null, unitCost: seeCost && cost != null ? D(cost).toFixed(2) : null,
      };
    });
    const suppliers = (await c.query("SELECT id, name_en FROM supplier WHERE active ORDER BY name_en")).rows as { id: string; name_en: string }[];
    return { lines, suppliers, seeCost, limit: await headOfficeLimit(c, j.branch_id), canSeePo: canAnywhere(ctx, "purchasing", "view") };
  });
}

const Decimal0 = (d: ReturnType<typeof D>) => (d.lt(0) ? D(0) : d);

/**
 * One purchase order for the lines ticked on the job card. Each order line is linked to its job line, so the part is
 * kept for the job when it arrives and an outside-work line is the job's cost. "save" places the order (or sends it
 * for approval when that is switched on); without it, or when a cost is not known, it stays a draft.
 * Form: supplier_id, delivery_date, note, pick.<lineId>=on, qty.<lineId>, price.<lineId>.
 */
export async function raiseJobPo(ctx: Ctx, jobId: string, f: Record<string, unknown>, save: boolean) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT id, doc_no, branch_id, status FROM job_card WHERE id = $1 FOR UPDATE", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    if (!can(ctx, "purchasing", "create", j.branch_id)) throw forbidden("Raising a purchase order needs the purchasing permission at this branch.");
    if (!JOB_PO_OPEN.includes(j.status)) throw invalid("Parts can be ordered for this job only while it is open (not invoiced, closed or cancelled).");
    const sup = optStr(f.supplier_id);
    if (!sup) throw invalid("Choose the supplier.");
    const seeCost = canSee(ctx, "purchase_cost", j.branch_id);
    const rows = (await c.query(LINE_SQL, [jobId])).rows;
    const picked = rows.filter((r) => ["on", "1", "true"].includes(String(f[`pick.${r.id}`] ?? "")));
    if (!picked.length) throw invalid("Tick at least one line to order.");
    const at: Ctx = { ...ctx, currentBranchId: j.branch_id };
    const po = await newPo(c, at, j.branch_id, sup, { note: optStr(f.note) ?? `For job ${j.doc_no}`, delivery_date: optStr(f.delivery_date) });
    let zero = false;
    for (const [k, r] of picked.entries()) {
      const label = `Line ${r.line_no} (${r.description})`;
      const open = Decimal0(D(r.qty).minus(r.ordered));
      const qty = str(f[`qty.${r.id}`]) ? parseDec(f[`qty.${r.id}`], `${label}: quantity`, { min: "0.001", dp: 3 }) : open;
      if (qty.lte(0)) throw invalid(`${label} is already on order for its full quantity.`);
      if (qty.gt(open)) throw invalid(`${label}: only ${open.toString()} is left to order (${D(r.ordered).toString()} of ${D(r.qty).toString()} is on order already).`);
      if (r.source_type === "transfer" && r.source_ref) throw invalid(`${label} is already coming from another branch on transfer ${r.source_ref}.`);
      const known = r.item_id ? D(r.known_cost ?? 0) : (D(r.direct_cost ?? 0).gt(0) ? D(r.direct_cost).div(r.qty) : D(0));
      const price = seeCost && str(f[`price.${r.id}`]) ? parseDec(f[`price.${r.id}`], `${label}: unit cost`, { min: 0, dp: 4 }) : known;
      if (price.lte(0)) zero = true;
      await insertPoLine(c, { id: po.id, branch_id: j.branch_id }, {
        item_id: r.item_id ?? undefined, description: r.item_id ? undefined : r.description, qty: qty.toFixed(3), unit_price: price.toFixed(4),
        vat_code: r.item_id ? undefined : "SR", job_line_id: r.id, _line_no: k + 1,
      });
      // A part that is short here waits for this order: it is kept for the job when it arrives.
      if (r.commitment_id && D(r.back_ordered).gt(0) && !r.source_ref)
        await c.query("UPDATE stock_commitment SET source_type = 'po', source_ref = $2, expected_date = coalesce($3::date, expected_date) WHERE id = $1", [r.commitment_id, po.docNo, optStr(f.delivery_date)]);
    }
    let status = "draft";
    if (save && !zero) status = await submitPoIn(c, at, po.id);
    const total = (await c.query("SELECT grand_total FROM purchase_order WHERE id = $1", [po.id])).rows[0].grand_total;
    const limit = await headOfficeLimit(c, j.branch_id);
    await audit(c, ctx, "job_card", jobId, "po_raised", { po: po.docNo, lines: picked.length, status }, j.branch_id);
    return { id: po.id, docNo: po.docNo, status: status === "approved" ? "approved" : status === "draft" ? "draft" : "pending_approval",
      noCost: save && zero, headOffice: status !== "approved" && status !== "draft" && limit !== null && D(total).gt(limit) };
  });
}

/** One order line of a job line, with what is still to arrive (client, 5 Dec: receive it from the job card). */
export type JobPartPo = JobLinePo & { poLineId: string; toReceive: string; unitPrice: string | null };

/** A part, consumable or outside-work line of a job, with each step: ordered, received, issued. */
export type JobPartRow = {
  id: string; lineNo: number; description: string; partNo: string | null; lineType: string; approval: string;
  /** The part's item (client, 7 Dec: its part number links to the item profile). */
  itemId?: string | null;
  stock: boolean; qty: string; issued: string; short: string; transfer: { id: string; docNo: string; status: string } | null; pos: JobPartPo[];
  /** Other branches' free stock of the part (client, 5 Dec: "received but not in stock": it may be at another branch). */
  elsewhere: { branchId: string; code: string; free: string }[];
  /** Orders for this stock part received as a typed (non-stock) line: no stock came in, so there is nothing to issue. */
  typedReceipts: string[];
};

/**
 * Client, 5 Dec ("moving around multiple places, getting confused"): the whole parts story of a job on one panel of
 * the job card: what is ordered, what has arrived and what is issued to the job, with the next button for each line.
 */
export async function jobPartsFlow(ctx: Ctx, jobId: string) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT id, branch_id, status FROM job_card WHERE id = $1", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    // A technician opens the job cards they work on (workshop view): they see the parts too, without any buttons.
    if (!can(ctx, "jobs", "view", j.branch_id) && !can(ctx, "stock", "view", j.branch_id) && !can(ctx, "workshop", "view", j.branch_id)) throw forbidden();
    const seeCost = canSee(ctx, "purchase_cost", j.branch_id);
    const lines = (await c.query(
      `SELECT l.id, l.line_no, l.description, l.line_type, l.item_id, l.approval_status, l.qty, l.issued_qty, i.part_no, i.item_type,
              coalesce(sc.back_ordered, 0) back_ordered, t.id transfer_id, t.doc_no transfer_no, t.status transfer_status
         FROM job_line l LEFT JOIN item i ON i.id = l.item_id
         LEFT JOIN stock_commitment sc ON sc.job_line_id = l.id AND sc.status = 'active'
         LEFT JOIN transfer t ON sc.source_type = 'transfer' AND t.doc_no = sc.source_ref
        WHERE l.job_card_id = $1 AND NOT l.removed AND l.approval_status IN ('approved','pending')
          AND l.line_type IN ('part','consumable','outside') AND coalesce(i.item_type, '') <> 'service'
        ORDER BY l.line_no`, [jobId])).rows;
    const pos = (await c.query(
      `SELECT pl.id po_line_id, pl.job_line_id, p.id po_id, p.doc_no, p.status, s.name_en supplier, pl.qty, pl.received_qty, pl.unit_price,
              (SELECT step_name FROM approval_task at JOIN approval_request ar ON ar.id = at.request_id
                WHERE ar.doc_type = 'purchase_order' AND ar.doc_id = p.id AND at.status = 'pending' ORDER BY at.created_at DESC LIMIT 1) waiting
         FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id JOIN supplier s ON s.id = p.supplier_id JOIN job_line l ON l.id = pl.job_line_id
        WHERE l.job_card_id = $1 ORDER BY p.created_at, pl.line_no`, [jobId])).rows;
    const items = [...new Set(lines.filter((l) => l.item_id).map((l) => l.item_id))];
    const free = items.length ? (await c.query(
      `SELECT sb.item_id, sb.branch_id, b.code, (sb.on_hand - sb.committed - sb.reserved)::text free FROM stock_balance sb JOIN branch b ON b.id = sb.branch_id
        WHERE sb.item_id = ANY($1::uuid[]) AND sb.branch_id <> $2 AND b.active AND sb.on_hand - sb.committed - sb.reserved > 0
        ORDER BY sb.on_hand - sb.committed - sb.reserved DESC`, [items, j.branch_id])).rows : [];
    const typed = (await c.query(
      `SELECT pl.job_line_id, p.doc_no FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id JOIN job_line l ON l.id = pl.job_line_id
         LEFT JOIN item pi ON pi.id = pl.item_id
        WHERE l.job_card_id = $1 AND l.item_id IS NOT NULL AND pl.received_qty > 0 AND (pl.item_id IS NULL OR pi.item_type IN ('non_stock','service'))`, [jobId])).rows;
    const rows: JobPartRow[] = lines.map((l) => ({
      id: l.id, lineNo: l.line_no, description: l.description, partNo: l.part_no ?? null, itemId: l.item_id ?? null, lineType: l.line_type, approval: l.approval_status,
      stock: !!l.item_id && !["non_stock", "service"].includes(l.item_type ?? ""), qty: D(l.qty).toString(), issued: D(l.issued_qty).toString(),
      short: D(l.back_ordered).toString(), transfer: l.transfer_id ? { id: l.transfer_id, docNo: l.transfer_no, status: l.transfer_status } : null,
      elsewhere: free.filter((f) => f.item_id === l.item_id).map((f) => ({ branchId: f.branch_id, code: f.code, free: D(f.free).toString() })),
      typedReceipts: typed.filter((t) => t.job_line_id === l.id).map((t) => t.doc_no),
      pos: pos.filter((p) => p.job_line_id === l.id).map((p) => ({
        poId: p.po_id, poLineId: p.po_line_id, docNo: p.doc_no, status: p.status, supplier: p.supplier, waiting: p.waiting ?? null,
        qty: D(p.qty).toString(), received: D(p.received_qty).toString(), toReceive: D(p.qty).minus(p.received_qty).toString(),
        unitPrice: seeCost ? D(p.unit_price).toFixed(2) : null,
      })),
    }));
    return {
      rows, seeCost, open: JOB_PO_OPEN.includes(j.status),
      canOrder: can(ctx, "purchasing", "create", j.branch_id),
      canReceive: can(ctx, "stock", "create", j.branch_id) || can(ctx, "purchasing", "edit", j.branch_id),
      canIssue: can(ctx, "stock", "edit", j.branch_id),
      canTransfer: can(ctx, "stock", "create", j.branch_id),
    };
  });
}

/** The one next step of a line, in plain words, and which button the panel shows for it. */
export type PartStep = { text: string; tone: "green" | "amber" | "blue" | "grey"; action: "none" | "order" | "place" | "receive" | "issue" | "transfer" | "transfer_receive"; po?: JobPartPo };

export function partNextStep(r: JobPartRow): PartStep {
  const live = r.pos.filter((p) => !["cancelled", "rejected"].includes(p.status));
  const arriving = live.find((p) => ["approved", "partly_received"].includes(p.status) && D(p.toReceive).gt(0));
  const draft = live.find((p) => p.status === "draft");
  const pending = live.find((p) => p.status === "pending_approval");
  const toIssue = D(r.qty).minus(r.issued);
  if (r.approval !== "approved") return { text: "Waiting for the customer's approval", tone: "grey", action: "none" };
  if (r.stock && toIssue.lte(0)) return { text: "Done: issued to the job", tone: "green", action: "none" };
  if (!r.stock && live.length && !arriving && !draft && !pending) return { text: "Done: received for the job (nothing to issue)", tone: "green", action: "none" };
  if (arriving) return { text: `Ordered on ${arriving.docNo}: when it arrives, receive it here`, tone: "blue", action: "receive", po: arriving };
  if (draft) return { text: `Order ${draft.docNo} is a draft: place it`, tone: "amber", action: "place", po: draft };
  if (pending) return { text: `Order ${pending.docNo} is waiting for approval${pending.waiting ? ` (${pending.waiting})` : ""}`, tone: "amber", action: "none", po: pending };
  if (r.transfer && r.transfer.status === "dispatched") return { text: `Transfer ${r.transfer.docNo} is on its way: when it arrives, receive it here`, tone: "blue", action: "transfer_receive" };
  if (r.transfer && r.transfer.status !== "received") return { text: `Coming from another branch on transfer ${r.transfer.docNo} (${r.transfer.status === "requested" ? "waiting for that branch to approve" : "that branch is picking it"})`, tone: "blue", action: "transfer" };
  if (r.stock && D(r.short).gt(0) && r.typedReceipts.length) return { text: "Received as a typed line: no stock came in", tone: "amber", action: "none" };
  if (r.stock && D(r.short).gt(0) && r.elsewhere.length) return { text: `Not in stock here (${r.short} short), but ${r.elsewhere.map((e) => `${e.code} has ${e.free}`).join(", ")}: ask for a transfer, or order it`, tone: "amber", action: "order" };
  if (r.stock && D(r.short).gt(0)) return { text: `Not in stock here (${r.short} short): order it`, tone: "amber", action: "order" };
  if (r.stock) return { text: `In stock: issue ${toIssue.toString()} to the job`, tone: "blue", action: "issue" };
  // Client, 5 Dec (HQ-0013): a part that is not kept in stock is bought for the job; once received it is on the job.
  if (r.lineType !== "outside") return { text: "Not a stock part: order it for this job. When it is received it goes straight to this job", tone: "amber", action: "order" };
  return { text: "Outside work: order it from the supplier if it is bought in", tone: "grey", action: "order" };
}
