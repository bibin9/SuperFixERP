import { blockSql, toChunk } from "../paging";
import { datesSql, datesArgs, type ListDates } from "@/lib/list-dates";
import type { PoolClient } from "pg";
import { Ctx, assertCan, can, canSee, roleAt, redact, fieldLevel } from "../access";
import { withTx } from "../db";
import { workedHoursSql } from "./worked-sql";
import { forbidden, invalid, notFound, conflict } from "../errors";
import { audit } from "./audit";
import { claimRequest, finishRequest } from "./requests";
import { nextDocNo } from "./numbering";
import { getSetting } from "./settings";
import { D, r2, parseDec } from "../money";
import { optStr, required, optInt, str, normaliseVin, optOdometer, realOdometer, MAX_ODOMETER_KM } from "../validate";
import { releaseCommitment } from "./stock";
import { history as approvalHistory } from "./workflow";

/** M02 enquiries and M03 job cards. */

function currentBranch(ctx: Ctx) {
  if (!ctx.currentBranchId) throw invalid("Choose a branch first.");
  return ctx.currentBranchId;
}

// ---------- job cards ----------

// A job card exists only after the customer approved a quotation, so it starts at Approved.
// Booked, checked in and quoted are enquiry stages (FSD v0.10).
const TRANSITIONS: Record<string, string[]> = {
  approved: ["in_progress", "awaiting_parts", "cancelled"],
  awaiting_parts: ["in_progress", "cancelled"],
  in_progress: ["quality_check", "cancelled"],
  quality_check: ["ready", "in_progress"],
  ready: ["delivered", "invoiced"],
  delivered: ["invoiced"],
  invoiced: ["closed"],
  closed: [],
  cancelled: [],
};
export const STATUS_LABEL: Record<string, string> = {
  approved: "Approved",
  awaiting_parts: "Awaiting parts", in_progress: "In progress", quality_check: "Quality check", ready: "Ready", delivered: "Delivered",
  invoiced: "Invoiced", closed: "Closed", cancelled: "Cancelled",
};
export const nextStatuses = (s: string) => TRANSITIONS[s] ?? [];
export const JOB_EDITABLE = ["approved", "awaiting_parts", "in_progress", "quality_check"];
const EDITABLE = JOB_EDITABLE;

export async function setStatus(c: PoolClient, ctx: Ctx | null, job: { id: string; branch_id: string; status: string }, to: string, reason?: string | null) {
  await c.query("UPDATE job_card SET status = $2, updated_at = now(), version = version + 1 WHERE id = $1", [job.id, to]);
  await c.query("INSERT INTO job_status_history (job_card_id, branch_id, from_status, to_status, reason, user_id) VALUES ($1,$2,$3,$4,$5,$6)",
    [job.id, job.branch_id, job.status, to, reason ?? null, ctx?.userId ?? null]);
}

export async function listJobs(ctx: Ctx, status = "", q = "", offset = 0, dates?: ListDates) {
  if (!can(ctx, "jobs", "view") && !can(ctx, "workshop", "view")) throw forbidden();
  const ownOnly = !can(ctx, "jobs", "view");
  const late = status === "late";
  const term = q.trim().slice(0, 80);
  return toChunk(await withTx(ctx, async (c) => (await c.query(
    `SELECT j.id, j.customer_id, j.doc_no, j.status, j.job_type, j.promised_at, j.created_at, b.code branch_code, b.name_en branch_name, v.make, v.model, v.model_year, v.registered_in, v.plate_code, v.plate_number,
            c.customer_type, c.title, c.first_name, c.last_name, c.company_name, u.full_name advisor_name,
            (SELECT string_agg(x.description, ' + ' ORDER BY x.line_no) FROM (SELECT l.description, l.line_no FROM job_line l WHERE l.job_card_id = j.id AND l.line_type IN ('labour','part') ORDER BY l.line_no LIMIT 2) x) summary,
            (j.promised_at < now() AND j.status NOT IN ('ready','delivered','invoiced','closed','cancelled')) late,
            (j.checked_in_at IS NULL AND j.status IN ('approved','awaiting_parts')) draft,
            j.branch_id,
            (SELECT string_agg(DISTINCT tu.full_name, ', ') FROM job_line l JOIN job_assignment a ON a.job_line_id = l.id JOIN app_user tu ON tu.id = a.technician_id WHERE l.job_card_id = j.id AND NOT l.removed) techs,
            (SELECT coalesce(sum(l.standard_hours), 0) FROM job_line l WHERE l.job_card_id = j.id AND l.line_type = 'labour' AND l.approval_status = 'approved' AND NOT l.removed) std_h,
            ${workedHoursSql("e.job_card_id = j.id")} actual_h,
            (SELECT coalesce(sum(round(l.qty * l.unit_price, 2) - l.discount_amount), 0) FROM job_line l WHERE l.job_card_id = j.id AND l.approval_status = 'approved' AND NOT l.removed) value
       FROM job_card j JOIN branch b ON b.id = j.branch_id JOIN vehicle v ON v.id = j.vehicle_id JOIN customer c ON c.id = j.customer_id LEFT JOIN app_user u ON u.id = j.advisor_id
      WHERE ($1 = '' OR $1 = 'late' OR j.status = $1 OR ($1 = 'active' AND j.status NOT IN ('closed','cancelled')))
        AND (NOT $4 OR (j.promised_at < now() AND j.status NOT IN ('ready','delivered','invoiced','closed','cancelled')))
        AND ($5 = '' OR concat_ws(' ', j.doc_no, v.plate_code, v.plate_number, v.make, v.model, v.vin, c.first_name, c.last_name, c.company_name, c.mobile) ILIKE '%' || $5 || '%')
        AND (NOT $2 OR EXISTS (SELECT 1 FROM job_line l WHERE l.job_card_id = j.id AND (l.technician_id = $3 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $3))))
        AND ${datesSql("j.created_at", 6)}
      ORDER BY j.created_at DESC ${blockSql(offset)}`, [status, ownOnly, ctx.userId, late, term, ...datesArgs(dates)],
  )).rows.map((r) => (canSee(ctx, "selling_price", r.branch_id) ? r : { ...r, value: null }))), offset);
}

export const LINE_FIELDS = { unit_price: "selling_price", discount_amount: "discount", avg_cost: "purchase_cost", margin_pct: "purchase_cost" };
export const QLINE_FIELDS = { unit_price: "selling_price", gross_amount: "selling_price", line_discount: "discount", doc_discount_share: "discount", taxable_amount: "selling_price", vat_amount: "selling_price", line_total: "selling_price" };
export const Q_FIELDS = { gross_amount: "selling_price", discount_total: "discount", doc_discount_amount: "discount", taxable_total: "selling_price", vat_total: "selling_price", grand_total: "selling_price", approved_total: "selling_price" };

/** Job card with lines, quotations and history. Prices and costs are removed per field permissions. */
export async function getJob(ctx: Ctx, id: string) {
  return withTx(ctx, async (c) => {
    const j = await c.query(
      `SELECT j.*, b.code branch_code, b.name_en branch_name, v.make, v.model, v.model_year, v.registered_in, v.plate_code, v.plate_number, v.vin, v.colour, v.odometer vehicle_odometer,
              c.customer_type, c.title, c.first_name, c.last_name, c.company_name, c.mobile, c.whatsapp, c.trn, u.full_name advisor_name, e.doc_no enquiry_no, (SELECT sq.doc_no FROM quotation sq WHERE sq.id = j.source_quotation_id) source_quote_no,
              e.service_asked enquiry_asked, e.notes enquiry_notes, e.doc_date::text enquiry_date, e.source enquiry_source, e.contact_name enquiry_contact,
              e.contact_mobile enquiry_contact_mobile, e.follow_up_at enquiry_follow_up, e.odometer_in enquiry_odometer, e.fuel_level enquiry_fuel,
              e.complaints enquiry_complaints, e.valuables enquiry_valuables, ea.full_name enquiry_advisor,
              (SELECT oj.doc_no FROM job_card oj WHERE oj.id = j.original_job_id) original_job_no
         FROM job_card j JOIN branch b ON b.id = j.branch_id JOIN vehicle v ON v.id = j.vehicle_id JOIN customer c ON c.id = j.customer_id
         LEFT JOIN app_user u ON u.id = j.advisor_id LEFT JOIN enquiry e ON e.id = j.enquiry_id LEFT JOIN app_user ea ON ea.id = e.assigned_to WHERE j.id = $1`, [id]);
    if (!j.rowCount) throw notFound("Job card");
    const job = j.rows[0];
    const ownOnly = !can(ctx, "jobs", "view", job.branch_id);
    if (ownOnly) {
      if (!can(ctx, "workshop", "view", job.branch_id)) throw forbidden();
      const mine = await c.query("SELECT 1 FROM job_line l WHERE l.job_card_id = $1 AND (l.technician_id = $2 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $2))", [id, ctx.userId]);
      if (!mine.rowCount) throw notFound("Job card");
    }
    const lines = (await c.query(
      `SELECT l.*, sb.avg_cost, u.full_name technician_name, i.part_no, i.category item_category, i.warranty_months, i.item_type,
              sc.qty committed_qty, sc.back_ordered,
              (SELECT string_agg(ps.serial_no, ', ' ORDER BY ps.created_at) FROM part_serial ps WHERE ps.job_line_id = l.id) serial_nos
         FROM job_line l LEFT JOIN stock_balance sb ON sb.item_id = l.item_id AND sb.branch_id = l.branch_id
         LEFT JOIN app_user u ON u.id = l.technician_id LEFT JOIN item i ON i.id = l.item_id
         LEFT JOIN stock_commitment sc ON sc.job_line_id = l.id AND sc.status = 'active'
        WHERE l.job_card_id = $1 AND NOT l.removed ORDER BY l.line_no`, [id])).rows;
    await c.query("UPDATE quotation SET status = 'expired', updated_at = now(), version = version + 1 WHERE job_card_id = $1 AND status IN ('draft','pending_internal_approval','ready_to_send','sent') AND valid_until < current_date", [id]);
    const quotations = (await c.query("SELECT * FROM quotation WHERE job_card_id = $1 ORDER BY revision DESC", [id])).rows;
    const latest = quotations[0];
    const qlines = latest ? (await c.query("SELECT * FROM quotation_line WHERE quotation_id = $1 ORDER BY line_no", [latest.id])).rows : [];
    const statusHistory = (await c.query("SELECT h.*, u.full_name FROM job_status_history h LEFT JOIN app_user u ON u.id = h.user_id WHERE job_card_id = $1 ORDER BY at", [id])).rows;
    const invoices = (await c.query(`SELECT i.id, i.doc_no, i.doc_date, i.grand_total, i.paid_amount, i.credited_amount, i.invoice_kind, i.bill_to_name, i.source, i.customer_id FROM sales_invoice i
       WHERE i.job_card_id = $1 OR EXISTS (SELECT 1 FROM sales_invoice_job x WHERE x.invoice_id = i.id AND x.job_card_id = $1) ORDER BY i.doc_no`, [id])).rows;
    const invoicedLineIds = (await c.query("SELECT sil.job_line_id FROM sales_invoice_line sil JOIN job_line l ON l.id = sil.job_line_id WHERE l.job_card_id = $1", [id])).rows.map((r) => r.job_line_id as string);
    const warranty = (await c.query("SELECT id, doc_no, claim_ref FROM warranty_claim WHERE job_card_id = $1 ORDER BY doc_no", [id])).rows;
    const approvals = latest ? await approvalHistory(c, "discount", latest.id) : [];
    const b = job.branch_id;
    return {
      job,
      lines: redact(ctx, lines, LINE_FIELDS, () => b),
      quotations: redact(ctx, quotations, Q_FIELDS, () => b),
      quotationLines: redact(ctx, qlines, QLINE_FIELDS, () => b),
      statusHistory,
      invoices: canSee(ctx, "selling_price", b) ? invoices : [],
      invoicedLineIds, warranty,
      approvals,
      canSeePrices: canSee(ctx, "selling_price", b),
      ownJobsOnly: ownOnly,
    };
  });
}

async function lockJob(c: PoolClient, ctx: Ctx, id: string, action: "edit" | "cancel" | "approve" = "edit") {
  const j = await c.query("SELECT * FROM job_card WHERE id = $1 FOR UPDATE", [id]);
  if (!j.rowCount) throw notFound("Job card");
  assertCan(ctx, "jobs", action, j.rows[0].branch_id);
  return j.rows[0];
}

/**
 * FP-05 below-cost check without showing cost: flags a part line whose net selling price gives a
 * margin below the minimum margin setting, or is below cost.
 */
export async function isBelowMargin(c: PoolClient, branchId: string, itemId: string | null, qty: string, unitPrice: string, discount: string) {
  if (!itemId) return false;
  const b = await c.query("SELECT avg_cost FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [itemId, branchId]);
  const cost = D(b.rows[0]?.avg_cost ?? 0);
  if (cost.lte(0)) return false;
  const netUnit = D(qty).mul(unitPrice).minus(discount).div(qty);
  if (netUnit.lte(0)) return true;
  const minMargin = D(await getSetting(c, "pricing.min_margin_pct", branchId, 10)).div(100);
  return netUnit.minus(cost).div(netUnit).lt(minMargin);
}

export const ENQUIRY_QUOTABLE = ["open", "booked", "quoted", "approved"];
export type Owner = { kind: "job" | "enquiry"; id: string };

/**
 * Locks whatever owns the work lines. Before the job card exists that is the enquiry (the quotation
 * is built there); after it exists, new lines go on the job card as extra work (JC-07).
 */
async function lockOwner(c: PoolClient, ctx: Ctx, owner: Owner, atBilling = false) {
  if (owner.kind === "job") {
    const job = await lockJob(c, ctx, owner.id);
    // At billing (a line added on the invoice form) a Ready or Delivered job can still take a line.
    if (!(atBilling ? ["ready", "delivered", "invoiced"] : EDITABLE).includes(job.status)) throw invalid(`Lines cannot be changed while the job is ${STATUS_LABEL[job.status]}.`);
    return { branchId: job.branch_id as string, enquiryId: job.enquiry_id as string, jobId: job.id as string | null, extra: true, ref: job.doc_no as string };
  }
  const e = await c.query("SELECT * FROM enquiry WHERE id = $1 FOR UPDATE", [owner.id]);
  if (!e.rowCount) throw notFound("Enquiry");
  const enq = e.rows[0];
  assertCan(ctx, "jobs", "edit", enq.branch_id);
  if (enq.status === "converted") throw invalid("The job card exists already. Add extra work on the job card.");
  if (!ENQUIRY_QUOTABLE.includes(enq.status)) throw invalid("This enquiry is closed.");
  if (!enq.customer_id || !enq.vehicle_id) throw invalid("Pick the customer and the vehicle before adding work.");
  return { branchId: enq.branch_id as string, enquiryId: enq.id as string, jobId: null as string | null, extra: false, ref: enq.doc_no as string };
}

async function addLine(ctx: Ctx, owner: Owner, f: Record<string, unknown>) {
  return withTx(ctx, async (c) => {
    // A double press or a resend of the same form adds the line once (UAT: outside work came twice).
    if (f.request_key) {
      const prior = await claimRequest<{ id: string; belowMargin: boolean }>(c, ctx, f.request_key, "add_line", formPayload(owner, f));
      if (prior) return prior;
      const r = await addLineIn(c, ctx, owner, f);
      await quoteReportIn(c, ctx, owner, f.report_id, r.id);
      return finishRequest(c, f.request_key, r);
    }
    const r = await addLineIn(c, ctx, owner, f);
    await quoteReportIn(c, ctx, owner, f.report_id, r.id);
    return r;
  });
}

/**
 * Work added on the job card for a technician's "Found extra work" report closes that report as quoted, so the
 * advisor does not have to remember to (UAT, 2 Dec: the report stayed "To quote" after the work was added).
 */
export async function quoteReportIn(c: PoolClient, ctx: Ctx, owner: Owner, reportId: unknown, lineId: string, label?: string) {
  const rid = optStr(reportId);
  if (!rid || owner.kind !== "job") return;
  const x = (await c.query("SELECT status, branch_id FROM extra_work_report WHERE id = $1 AND job_card_id = $2 FOR UPDATE", [rid, owner.id])).rows[0];
  if (!x) throw invalid("That extra work report is not on this job.");
  if (x.status !== "open") return;
  const what = label ?? (await c.query("SELECT description FROM job_line WHERE id = $1", [lineId])).rows[0]?.description ?? "";
  const note = `Added under Job lines: ${what}`;
  await c.query("UPDATE extra_work_report SET status = 'quoted', handled_by = $2, handled_at = now(), handled_note = $3, quoted_line_id = coalesce(quoted_line_id, $4) WHERE id = $1", [rid, ctx.userId, note, lineId]);
  await audit(c, ctx, "extra_work_report", rid, "quoted", { note }, x.branch_id);
}

/** What the request key protects: the form's own fields, without the key and the page fields. */
export const formPayload = (owner: Owner, f: Record<string, unknown>) =>
  [owner, Object.entries(f).filter(([k]) => k !== "request_key" && !k.startsWith("$")).sort(([a], [b]) => a.localeCompare(b))];

/** Adds one work line inside the caller's transaction (also used to add a whole service bundle). */
export async function addLineIn(c: PoolClient, ctx: Ctx, owner: Owner, f: Record<string, unknown>, atBilling = false, bundle?: { id: string; group: string }) {
  {
    const o = await lockOwner(c, ctx, owner, atBilling);
    const type = required(f.line_type, "Line type");
    let description = optStr(f.description);
    let unitPrice: string | null = null;
    let qty = str(f.qty) || "1";
    let stdHours: string | null = null;
    let serviceId: string | null = null;
    let itemId: string | null = null;
    let vatCode = String(await getSetting(c, "tax.default_code", o.branchId, "SR"));
    if (type === "labour") {
      serviceId = required(f.service_id, "Service");
      const s = await c.query("SELECT * FROM service WHERE id = $1 AND active", [serviceId]);
      if (!s.rowCount) throw invalid("Service not found.");
      // WS-03: standard time copied from the master; later master changes do not change open work.
      stdHours = s.rows[0].standard_hours;
      qty = str(f.qty) || s.rows[0].standard_hours;
      unitPrice = s.rows[0].labour_rate;
      description = description || s.rows[0].name_en;
      vatCode = s.rows[0].vat_code;
    } else if (type === "part" || type === "consumable") {
      itemId = required(f.item_id, "Part");
      const i = await c.query("SELECT * FROM item WHERE id = $1 AND active", [itemId]);
      if (!i.rowCount) throw invalid("Part not found.");
      unitPrice = i.rows[0].list_price;
      description = description || `${i.rows[0].part_no} ${i.rows[0].description}`;
      vatCode = i.rows[0].vat_code;
    } else if (type !== "outside") throw invalid("Unknown line type.");
    if (!(await c.query("SELECT 1 FROM tax_code WHERE code = $1 AND active", [vatCode])).rowCount) throw invalid(`Tax code ${vatCode} is not active.`);
    // Advisors may change the price only with the Edit level on selling price.
    const priceLevel = fieldLevel(ctx, "selling_price", o.branchId);
    if (str(f.unit_price)) {
      if (priceLevel !== "edit" && unitPrice !== null && D(str(f.unit_price)).cmp(unitPrice) !== 0) throw forbidden("You cannot change the selling price.");
      unitPrice = parseDec(f.unit_price, "Unit price", { min: 0, dp: 2 }).toFixed(2);
    }
    // A bundle line may carry the price set on the bundle by the administrator.
    if (bundle && f.bundle_price !== null && f.bundle_price !== undefined && str(f.bundle_price)) unitPrice = D(str(f.bundle_price)).toFixed(2);
    if (unitPrice === null) throw invalid(`Enter the price for "${description ?? "the typed line"}".`);
    const q = parseDec(qty, "Quantity", { min: "0.001", dp: 3 });
    if (q.lte(0)) throw invalid("Quantity must be more than zero.");
    const discount = str(f.discount_amount) ? parseDec(f.discount_amount, "Discount", { min: 0, dp: 2 }) : D(0);
    if (discount.gt(0) && fieldLevel(ctx, "discount", o.branchId) !== "edit") throw forbidden("You cannot give a discount.");
    if (discount.gt(r2(q.mul(unitPrice)))) throw invalid("Discount cannot be more than the line amount.");
    const below = await isBelowMargin(c, o.branchId, itemId, q.toString(), unitPrice, discount.toFixed(2));
    const no = (await c.query(`SELECT coalesce(max(line_no),0)+1 n FROM job_line WHERE ${o.enquiryId ? "enquiry_id" : "job_card_id"} = $1`, [o.enquiryId ?? o.jobId])).rows[0].n;
    const r = await c.query(
      `INSERT INTO job_line (enquiry_id, job_card_id, branch_id, line_no, line_type, service_id, item_id, description, qty, standard_hours, unit_price, discount_amount, vat_code,
                             technician_id, extra_work, below_margin, created_by, bundle_id, bundle_group, for_request)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
      [o.enquiryId, o.jobId, o.branchId, no, type, serviceId, itemId, description, q.toFixed(3), stdHours, unitPrice, discount.toFixed(2), vatCode,
        o.jobId ? optStr(f.technician_id) : null, o.extra, below, ctx.userId, bundle?.id ?? null, bundle?.group ?? null, optStr(f.for_request)?.slice(0, 200) ?? null],
    );
    // Taken-off lines keep their row but sit after the live ones, so the new line is numbered right after the last live line.
    await renumberLines(c, { enquiry_id: o.enquiryId, job_card_id: o.jobId });
    await audit(c, ctx, "job_line", r.rows[0].id, "create", { ref: o.ref, description, qty: q.toFixed(3), unit_price: unitPrice, discount: discount.toFixed(2), below_margin: below, extra_work: o.extra }, o.branchId);
    return { id: r.rows[0].id as string, belowMargin: below };
  }
}

/** A work line on the enquiry, priced for the quotation. */
export const addEnquiryLine = (ctx: Ctx, enquiryId: string, f: Record<string, unknown>) => addLine(ctx, { kind: "enquiry", id: enquiryId }, f);
/** Extra work found on an open job card; it needs a revised quotation approved before work or billing (JC-07). */
export const addJobLine = (ctx: Ctx, jobId: string, f: Record<string, unknown>) => addLine(ctx, { kind: "job", id: jobId }, f);

/** Descriptions of extra work on the job that the customer has not answered yet. */
export async function pendingExtraWork(c: PoolClient, jobId: string) {
  return (await c.query("SELECT description FROM job_line WHERE job_card_id = $1 AND NOT removed AND approval_status = 'pending' ORDER BY line_no", [jobId])).rows.map((r) => r.description as string);
}

/** Clocks out every technician still clocked in (or paused) on the job, with the reason the job moved on. */
/**
 * Assigned technicians whose work on an approved line is not finished (UAT, 3 Dec): still working, paused, or not
 * started. The job goes to the quality check only when this is empty.
 */
export async function unfinishedWork(c: PoolClient, jobId: string, lineIds?: string[]) {
  return (await c.query(
    `WITH pairs AS (
       SELECT l.id line_id, l.description, l.branch_id, t.tech FROM job_line l
         CROSS JOIN LATERAL (SELECT l.technician_id tech WHERE l.technician_id IS NOT NULL UNION SELECT a.technician_id FROM job_assignment a WHERE a.job_line_id = l.id) t
        WHERE l.job_card_id = $1 AND NOT l.removed AND l.approval_status = 'approved' AND ($2::uuid[] IS NULL OR l.id = ANY($2::uuid[])))
     SELECT p.*, u.full_name, (SELECT e.kind FROM time_event e WHERE e.job_line_id = p.line_id AND e.technician_id = p.tech ORDER BY e.at DESC, e.created_at DESC LIMIT 1) last
       FROM pairs p JOIN app_user u ON u.id = p.tech ORDER BY p.description, u.full_name`, [jobId, lineIds ?? null])).rows
    .filter((r) => r.last !== "clock_out") as { line_id: string; description: string; branch_id: string; tech: string; full_name: string; last: string | null }[];
}

export async function clockOutEveryone(c: PoolClient, jobId: string, reason: string) {
  await c.query(
    `INSERT INTO time_event (branch_id, job_card_id, job_line_id, technician_id, kind, reason, device)
     SELECT e.branch_id, e.job_card_id, e.job_line_id, e.technician_id, 'clock_out', $2, 'auto'
       FROM (SELECT DISTINCT ON (technician_id, job_line_id) * FROM time_event WHERE job_card_id = $1 ORDER BY technician_id, job_line_id, at DESC, created_at DESC) e
      WHERE e.kind IN ('clock_in','resume','pause')`, [jobId, reason]);
}

/**
 * "Customer withdrew" (Superfix rule, 29 Nov): a manager drops a line the customer had approved, with a reason,
 * because the customer changed their mind or the work is not needed. Its parts commitment is released and it
 * becomes deferred work on the vehicle, so it is neither done nor billed and no longer stops the job closing.
 * Parts already issued go back to the store first; a line already billed needs a credit note instead.
 */
export async function withdrawLine(ctx: Ctx, lineId: string, reason: string) {
  const why = str(reason);
  if (why.length < 3) throw invalid("Say why the customer withdrew this work.", { field: "reason" });
  return withTx(ctx, async (c) => {
    const l = await c.query("SELECT * FROM job_line WHERE id = $1 FOR UPDATE", [lineId]);
    if (!l.rowCount || !l.rows[0].job_card_id) throw notFound("Line");
    const line = l.rows[0];
    const job = await lockJob(c, ctx, line.job_card_id, "cancel");
    if (["closed", "cancelled"].includes(job.status)) throw invalid("This job is closed.");
    if (line.removed || line.approval_status !== "approved") throw invalid("Only a line the customer approved can be withdrawn.");
    if ((await c.query("SELECT 1 FROM sales_invoice_line WHERE job_line_id = $1", [lineId])).rowCount || line.warranty_claim_id) throw invalid("This line is billed already. Use a credit note instead.");
    if (D(line.issued_qty).gt(0)) throw invalid("Parts were issued on this line. Return them to the store first.");
    if (D(line.direct_cost).gt(0)) throw invalid("A part was bought for this line. It cannot be withdrawn.");
    const left = await c.query("SELECT count(*)::int n FROM job_line WHERE job_card_id = $1 AND NOT removed AND approval_status = 'approved' AND id <> $2", [job.id, lineId]);
    if (!left.rows[0].n) throw invalid("This is the last approved line. Cancel the job instead.");
    await c.query("UPDATE job_line SET approval_status = 'deferred', version = version + 1 WHERE id = $1", [lineId]);
    await releaseCommitment(c, lineId);
    await c.query("UPDATE part_request SET status = 'cancelled', closed_by = $2, closed_at = now() WHERE job_line_id = $1 AND status IN ('open','needs_quote')", [lineId, ctx.userId]);
    // Anyone still clocked on this line is clocked out.
    await c.query(
      `INSERT INTO time_event (branch_id, job_card_id, job_line_id, technician_id, kind, reason, device)
       SELECT e.branch_id, e.job_card_id, e.job_line_id, e.technician_id, 'clock_out', 'line_withdrawn', 'auto'
         FROM (SELECT DISTINCT ON (technician_id) * FROM time_event WHERE job_line_id = $1 ORDER BY technician_id, at DESC, created_at DESC) e
        WHERE e.kind IN ('clock_in','resume','pause')`, [lineId]);
    const followDays = Number(await getSetting(c, "quotation.deferred_follow_up_days", job.branch_id, 30));
    await c.query("INSERT INTO deferred_work (vehicle_id, branch_id, enquiry_id, job_card_id, description, follow_up_date) VALUES ($1,$2,$3,$4,$5, current_date + $6::int)",
      [job.vehicle_id, job.branch_id, job.enquiry_id, job.id, line.description, followDays]);
    await audit(c, ctx, "job_line", lineId, "customer_withdrew", { ref: job.doc_no, reason: why }, job.branch_id);
    // The withdrawn line may have been the last thing left to bill.
    const { maybeCloseJob } = await import("./billing");
    await maybeCloseJob(c, ctx, job.id);
  });
}

/**
 * Numbers the live lines 1, 2, 3 again after a line comes off (UAT, 3 Dec: the numbers kept their gaps), on the
 * screen and in print; removed lines are kept, numbered after them. Quotations already made keep their own numbers.
 */
/**
 * Lines are numbered 1, 2, 3 with no gaps (UAT, 3 Dec). On a job card the numbers follow the job's own lines: its
 * lines come first and the enquiry's lines that are not on the job (declined on the quotation) after them, so the
 * job card shows 1, 2 after the quotation's line 2 was declined or a line is removed. Removed lines go last.
 */
export async function renumberLines(c: PoolClient, line: { enquiry_id: string | null; job_card_id: string | null }) {
  if (line.job_card_id) {
    const e = (await c.query("SELECT enquiry_id FROM job_card WHERE id = $1", [line.job_card_id])).rows[0]?.enquiry_id ?? null;
    const where = "(job_card_id = $1 OR ($2::uuid IS NOT NULL AND enquiry_id = $2::uuid))";
    await c.query(`UPDATE job_line SET line_no = line_no + 100000 WHERE ${where}`, [line.job_card_id, e]);
    await c.query(
      `UPDATE job_line l SET line_no = x.n FROM (SELECT id, row_number() OVER (ORDER BY job_card_id IS DISTINCT FROM $1, removed, line_no) n FROM job_line WHERE ${where}) x
        WHERE x.id = l.id`, [line.job_card_id, e]);
    return;
  }
  if (!line.enquiry_id) return;
  await c.query("UPDATE job_line SET line_no = line_no + 100000 WHERE enquiry_id = $1", [line.enquiry_id]);
  await c.query(
    `UPDATE job_line l SET line_no = x.n FROM (SELECT id, row_number() OVER (ORDER BY removed, line_no) n FROM job_line WHERE enquiry_id = $1) x
      WHERE x.id = l.id`, [line.enquiry_id]);
}

export async function removeLine(ctx: Ctx, lineId: string) {
  return withTx(ctx, async (c) => {
    const l = await c.query("SELECT * FROM job_line WHERE id = $1 FOR UPDATE", [lineId]);
    if (!l.rowCount) throw notFound("Line");
    const line = l.rows[0];
    const o = await lockOwner(c, ctx, line.job_card_id ? { kind: "job", id: line.job_card_id } : { kind: "enquiry", id: line.enquiry_id });
    if (D(line.issued_qty).gt(0)) throw invalid("Parts were issued on this line. Return them to the store first.");
    if (line.approval_status === "approved") throw invalid("The customer approved this line. Create a revised quotation instead.");
    if ((await c.query("SELECT 1 FROM time_event WHERE job_line_id = $1 LIMIT 1", [lineId])).rowCount) throw invalid("A technician has clocked time on this line, so it stays on the job.");
    await c.query("UPDATE job_line SET removed = true, version = version + 1 WHERE id = $1", [lineId]);
    await releaseCommitment(c, lineId);
    const cancelled = await supersedeQuotesWith(c, [lineId]);
    await renumberLines(c, line);
    await audit(c, ctx, "job_line", lineId, "remove", { ref: o.ref, line_no: line.line_no, description: line.description, qty: line.qty, quotations_cancelled: cancelled }, o.branchId);
    return { cancelled };
  });
}

/**
 * A line taken off the work must not stay on a quotation the customer can still answer: the open quotation
 * that lists it (draft, waiting for the manager, ready or sent) is cancelled, and its discount approval
 * recalled, so the advisor saves and sends a new revision without the line. Returns the cancelled numbers.
 */
async function supersedeQuotesWith(c: PoolClient, lineIds: string[]) {
  const qs = (await c.query(
    `SELECT q.id, q.doc_no FROM quotation q
      WHERE q.status IN ('draft','pending_internal_approval','ready_to_send','sent')
        AND EXISTS (SELECT 1 FROM quotation_line ql WHERE ql.quotation_id = q.id AND ql.job_line_id = ANY($1::uuid[])) FOR UPDATE`, [lineIds])).rows;
  if (!qs.length) return [] as string[];
  const ids = qs.map((q) => q.id);
  await c.query("UPDATE quotation SET status = 'superseded', updated_at = now(), version = version + 1 WHERE id = ANY($1::uuid[])", [ids]);
  await c.query("UPDATE approval_request SET status = 'recalled', decided_at = now() WHERE doc_type = 'discount' AND status = 'pending' AND doc_id = ANY($1::uuid[])", [ids]);
  return qs.map((q) => q.doc_no as string);
}
export const removeJobLine = removeLine;

/**
 * Removes every line of one added bundle (UAT: "bundle remove"). Only while none of them is approved by the
 * customer or has parts issued; single lines of the bundle can still be removed one by one with Remove.
 */
export async function removeBundleGroup(ctx: Ctx, group: string) {
  if (!/^[0-9a-f-]{36}$/i.test(group)) throw invalid("Bundle not found.");
  return withTx(ctx, async (c) => {
    // Lines first, then the owner: the same lock order as removing a single line.
    const lines = (await c.query("SELECT * FROM job_line WHERE bundle_group = $1 AND NOT removed ORDER BY line_no FOR UPDATE", [group])).rows;
    if (!lines.length) throw notFound("Bundle");
    const first = lines[0];
    const o = await lockOwner(c, ctx, first.job_card_id ? { kind: "job", id: first.job_card_id } : { kind: "enquiry", id: first.enquiry_id });
    for (const l of lines) {
      if (D(l.issued_qty).gt(0)) throw invalid(`Parts were issued on line ${l.line_no}. Return them to the store first, or remove the other lines one by one.`);
      if (l.approval_status === "approved") throw invalid(`The customer approved line ${l.line_no}. Remove the other lines one by one, or make a revised quotation.`);
    }
    for (const l of lines) {
      await c.query("UPDATE job_line SET removed = true, version = version + 1 WHERE id = $1", [l.id]);
      await releaseCommitment(c, l.id);
      await audit(c, ctx, "job_line", l.id, "remove", { ref: o.ref, bundle_group: group }, o.branchId);
    }
    const cancelled = await supersedeQuotesWith(c, lines.map((l) => l.id));
    await renumberLines(c, first);
    return { count: lines.length, cancelled };
  });
}

/** Manual status change, limited to the allowed next steps (JC-06), with the late-job rule (DL-02). */
export async function changeStatus(ctx: Ctx, jobId: string, to: string, f: { reason?: string; delay_reason?: string; delay_note?: string; version?: string } = {}) {
  return withTx(ctx, async (c) => {
    const job = await lockJob(c, ctx, jobId, to === "cancelled" ? "cancel" : "edit");
    if (f.version && Number(f.version) !== job.version) throw conflict();
    if (!nextStatuses(job.status).includes(to)) throw invalid(`A job cannot move from ${STATUS_LABEL[job.status]} to ${STATUS_LABEL[to] ?? to}.`);
    if (["approved", "invoiced"].includes(to)) throw invalid("This status is set automatically.");
    if (to === "ready") throw invalid("A job becomes Ready when it passes the quality check.");
    if (to === "delivered") throw invalid("Use the delivery form to hand the car over.");
    if (to === "closed" && !str(f.reason)) throw invalid("Give a reason for closing.");
    if (to === "closed") {
      // The same conditions as closing by itself: handed over, nothing left to bill, every invoice settled.
      const { closeBlockers } = await import("./billing");
      const why = await closeBlockers(c, jobId);
      if (why.length) throw invalid(`This job cannot be closed yet: ${why.join("; ")}.`);
    }
    if (f.delay_reason) {
      await c.query("UPDATE job_card SET delay_reason = $2, delay_note = $3 WHERE id = $1", [jobId, f.delay_reason, optStr(f.delay_note)]);
      job.delay_reason = f.delay_reason;
    }
    const late = job.promised_at && new Date(job.promised_at) < new Date() && !["ready", "delivered", "invoiced", "closed", "cancelled"].includes(job.status);
    if (late && !job.delay_reason && to !== "cancelled") throw invalid("This job is late. Enter a delay reason before moving it on.");
    if (to === "cancelled") {
      // JC rule 7: only with no clocked time, no issued parts and no posted invoice.
      const issued = await c.query("SELECT 1 FROM job_line WHERE job_card_id = $1 AND (issued_qty > 0 OR direct_cost > 0)", [jobId]);
      const inv = await c.query("SELECT 1 FROM sales_invoice WHERE job_card_id = $1 UNION ALL SELECT 1 FROM sales_invoice_job WHERE job_card_id = $1", [jobId]);
      if (inv.rowCount) throw invalid("A job with an invoice cannot be cancelled.");
      if ((await c.query("SELECT 1 FROM job_line WHERE job_card_id = $1 AND direct_cost > 0", [jobId])).rowCount) throw invalid("A part was bought for this job, so it cannot be cancelled.");
      if (issued.rowCount) throw invalid("Parts were issued to this job. Return them to the store first, then cancel.");
      if ((await c.query("SELECT 1 FROM customer_advance WHERE job_card_id = $1 AND amount > used_amount", [jobId])).rowCount)
        throw invalid("The customer paid a deposit on this job. Refund the deposit first, then cancel.");
      if (!str(f.reason)) throw invalid("Give a reason for cancelling.");
      for (const l of (await c.query("SELECT id FROM job_line WHERE job_card_id = $1", [jobId])).rows) await releaseCommitment(c, l.id);
      await c.query("UPDATE quotation SET status = 'superseded' WHERE job_card_id = $1 AND status NOT IN ('superseded','declined','expired')", [jobId]);
      // Nothing more is to be fetched or quoted for a cancelled job: its open part requests leave the store
      // queue and open "found extra work" reports are closed, so nobody chases parts for a car that is not being done.
      await c.query("UPDATE part_request SET status = 'cancelled', closed_by = $2, closed_at = now() WHERE job_card_id = $1 AND status IN ('open','needs_quote')", [jobId, ctx.userId]);
      await c.query("UPDATE extra_work_report SET status = 'dismissed', handled_by = $2, handled_at = now(), handled_note = 'Job cancelled' WHERE job_card_id = $1 AND status = 'open'", [jobId, ctx.userId]);
      await c.query("UPDATE job_card SET cancel_reason = $2 WHERE id = $1", [jobId, f.reason]);
    }
    if (to === "in_progress" && !job.checked_in_at) throw invalid("Check the car in first: enter the odometer and save the check-in record on the job card.");
    if (to === "quality_check") {
      const open = await c.query(`SELECT 1 FROM job_line l LEFT JOIN item i ON i.id = l.item_id WHERE l.job_card_id = $1 AND NOT l.removed AND l.approval_status = 'approved'
                                     AND l.line_type IN ('part','consumable') AND coalesce(i.item_type, 'stock') <> 'service' AND l.issued_qty < l.qty`, [jobId]);
      if (open.rowCount) throw invalid("Some approved parts have not been issued from the store yet.");
      // Superfix rule (29 Nov): extra work still waiting for the customer's answer stops the job at this point.
      const waiting = await pendingExtraWork(c, jobId);
      if (waiting.length) throw invalid(`Extra work has no answer from the customer yet: ${waiting.join(", ")}. Quote it and record the customer's answer, or remove the line, first. The Next step box at the top of the job card shows where it is.`);
      // UAT, 3 Dec: the quality check comes only after the work is finished, confirmed by the technician (Work finished
      // on My jobs) or by a branch user with Mark work complete.
      const left = await unfinishedWork(c, jobId);
      if (left.length) throw invalid(`The work is not finished yet: ${left.map((r) => `${r.full_name} on ${r.description}`).join(", ")}. The technician taps Work finished on My jobs, or press Mark work complete on the job card.`);
    }
    // Superfix rule (29 Nov): nobody stays clocked in on a job that has gone to Quality check or was cancelled.
    if (to === "quality_check" || to === "cancelled") await clockOutEveryone(c, jobId, to === "quality_check" ? "quality_check" : "job_cancelled");
    await setStatus(c, ctx, job, to, optStr(f.reason));
    await audit(c, ctx, "job_card", jobId, "status", { status: { old: job.status, new: to }, reason: f.reason ?? null, delay_reason: f.delay_reason ?? null }, job.branch_id);
  });
}

export async function assignTechnician(ctx: Ctx, lineId: string, techId: string | null) {
  return withTx(ctx, async (c) => {
    const l = await c.query("SELECT * FROM job_line WHERE id = $1 FOR UPDATE", [lineId]);
    if (!l.rowCount) throw notFound("Job line");
    const job = await lockJob(c, ctx, l.rows[0].job_card_id);
    if (techId) {
      const t = await c.query("SELECT 1 FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id WHERE ubr.user_id = $1 AND ubr.branch_id = $2 AND r.code = 'technician'", [techId, job.branch_id]);
      if (!t.rowCount) throw invalid("That person is not a technician at this branch.");
    }
    await c.query("UPDATE job_line SET technician_id = $2, version = version + 1 WHERE id = $1", [lineId, techId]);
    await audit(c, ctx, "job_line", lineId, "assign", { technician_id: { old: l.rows[0].technician_id, new: techId } }, job.branch_id);
  });
}

export function roleCodeAt(ctx: Ctx, branchId?: string | null) {
  return roleAt(ctx, branchId)?.roleCode ?? "";
}

/** Job count per status for the filter chips (same scope as listJobs). */
export async function jobCounts(ctx: Ctx): Promise<Record<string, number>> {
  if (!can(ctx, "jobs", "view") && !can(ctx, "workshop", "view")) return {};
  const ownOnly = !can(ctx, "jobs", "view");
  const rows = await withTx(ctx, async (c) => (await c.query(
    `SELECT j.status, count(*)::int n, count(*) FILTER (WHERE j.promised_at < now() AND j.status NOT IN ('ready','delivered','invoiced','closed','cancelled'))::int late FROM job_card j
      WHERE (NOT $1 OR EXISTS (SELECT 1 FROM job_line l WHERE l.job_card_id = j.id AND (l.technician_id = $2 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $2))))
      GROUP BY j.status`, [ownOnly, ctx.userId])).rows);
  const out: Record<string, number> = { "": 0, late: 0, active: 0 };
  for (const r of rows) { out[r.status] = r.n; out[""] += r.n; out.late += r.late; if (!["closed", "cancelled"].includes(r.status)) out.active += r.n; }
  return out;
}

/**
 * "Send new time": a late (or soon late) job gets a new promised time and a delay reason. The customer
 * message is prepared afterwards from the "new_time" template. Returns the new time as the customer reads it.
 */
export async function setNewTime(ctx: Ctx, jobId: string, f: { promised_at?: string; delay_reason?: string; delay_note?: string }) {
  return withTx(ctx, async (c) => {
    const job = await lockJob(c, ctx, jobId, "edit");
    if (["ready", "delivered", "invoiced", "closed", "cancelled"].includes(job.status)) throw invalid("This job is already finished.");
    const at = required(f.promised_at, "New promised time");
    const reason = required(f.delay_reason, "Delay reason");
    const r = await c.query(
      `UPDATE job_card SET promised_at = $2::timestamptz, delay_reason = $3, delay_note = $4, updated_at = now(), updated_by = $5, version = version + 1
        WHERE id = $1 AND $2::timestamptz > now()
        RETURNING to_char(promised_at AT TIME ZONE 'Asia/Dubai', 'Dy DD Mon, HH24:MI') label`,
      [jobId, at, reason, optStr(f.delay_note), ctx.userId]);
    if (!r.rowCount) throw invalid("The new promised time must be later than now.", { field: "promised_at" });
    await audit(c, ctx, "job_card", jobId, "new_time", { promised_at: { old: job.promised_at, new: at }, delay_reason: reason }, job.branch_id);
    return { label: String(r.rows[0].label), reason };
  });
}

// ---------- check-in record: damage diagram, photos, customer's signature ----------
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Saves the damage marks and, when given, the customer's signature. A signature, once taken, is not replaced. */
export async function saveCheckin(ctx: Ctx, jobId: string, f: { damage?: string; signature?: string; signed_name?: string; odometer_in?: string; fuel_level?: string; vin?: string; colour?: string; job_type?: string; original_job_no?: string }) {
  const { ZONES, KINDS } = await import("../checkin");
  let marks: { z: string; k: string }[] = [];
  try { marks = JSON.parse(f.damage || "[]"); } catch { throw invalid("The damage marks could not be read. Mark them again."); }
  if (!Array.isArray(marks) || marks.length > ZONES.length) throw invalid("The damage marks could not be read. Mark them again.");
  marks = marks.map((m) => {
    if (!ZONES.some(([z]) => z === m?.z) || !KINDS.some(([k]) => k === m?.k)) throw invalid("Unknown part of the car or kind of damage.");
    return { z: m.z, k: m.k };
  });
  const sig = str(f.signature);
  if (sig) {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(sig);
    if (!m || sig.length > 400000 || !Buffer.from(m[1].slice(0, 16), "base64").subarray(0, 8).equals(PNG_SIG)) throw invalid("The signature could not be read. Ask the customer to sign again.");
  }
  return withTx(ctx, async (c) => {
    const job = await lockJob(c, ctx, jobId, "edit");
    if (["closed", "cancelled"].includes(job.status)) throw invalid("This job is closed.");
    if (sig && job.checkin_signature) throw invalid("The customer has signed the check-in already.");
    // Check-in (UAT, 2 Dec): the odometer reading plus this record. Work can only start once the car is checked in.
    const odo = str(f.odometer_in) ? optOdometer(f.odometer_in) : job.odometer_in;
    if (odo === null || odo === undefined) throw invalid("Enter the odometer reading to check the car in.", { field: "odometer_in" });
    // UAT, 7 Dec: a draft job card (made from the customer's yes) already carries the enquiry's reading, so the check
    // against the car's last recorded reading ran only when the job had no reading at all and a draft skipped it
    // (odometer 5 was taken against 58,200 km). It now runs until the car is checked in, whatever the draft carries.
    if (job.odometer_in == null || !job.checked_in_at) {
      const v = (await c.query("SELECT odometer FROM vehicle WHERE id = $1", [job.vehicle_id])).rows[0];
      if (realOdometer(v?.odometer) && odo < v.odometer) throw invalid(`Odometer is lower than the last recorded reading (${v.odometer} km).`, { field: "odometer_in" });
    }
    if (odo !== job.odometer_in) {
      // A reading above the limit saved earlier (HQ-0013, 5,000,000 km) is replaced by the corrected one.
      await c.query("UPDATE vehicle SET odometer = greatest(CASE WHEN odometer > $3 THEN 0 ELSE coalesce(odometer, 0) END, $2) WHERE id = $1", [job.vehicle_id, odo, MAX_ODOMETER_KM]);
    }
    const fuel = str(f.fuel_level) ? optInt(f.fuel_level, "Fuel level", 0, 8) : job.fuel_level;
    // Vehicle details still missing on the car's record are completed here (draft job card, UAT 2 Dec); what is
    // already known is shown, not asked again.
    const vin = normaliseVin(f.vin);
    const colour = optStr(f.colour);
    if (vin || colour) {
      const v = (await c.query("SELECT vin, colour FROM vehicle WHERE id = $1 FOR UPDATE", [job.vehicle_id])).rows[0];
      if (vin && !v.vin) {
        if ((await c.query("SELECT 1 FROM vehicle WHERE vin = $1 AND id <> $2", [vin, job.vehicle_id])).rowCount) throw invalid("Another vehicle already has this VIN.", { field: "vin" });
        await c.query("UPDATE vehicle SET vin = $2, vin_missing_reason = NULL, updated_at = now(), updated_by = $3 WHERE id = $1", [job.vehicle_id, vin, ctx.userId]);
      }
      if (colour && colour !== v.colour) await c.query("UPDATE vehicle SET colour = $2, updated_at = now(), updated_by = $3 WHERE id = $1", [job.vehicle_id, colour, ctx.userId]);
    }
    await c.query("UPDATE job_card SET odometer_in = $2, fuel_level = $3, checked_in_at = coalesce(checked_in_at, now()), checked_in_by = coalesce(checked_in_by, $4) WHERE id = $1",
      [jobId, odo, fuel, ctx.userId]);
    await c.query("UPDATE enquiry SET booking_status = 'checked_in' WHERE id = $1 AND booking_status = 'booked'", [job.enquiry_id]);
    // UAT, 7 Dec: the job type, and for a warranty comeback the original job number, are set here again. They were on
    // the old Create job card form, which became one press on 2 Dec, so a comeback could no longer be recorded.
    if ("job_type" in f) await setJobType(c, ctx, job, f.job_type, f.original_job_no);
    await c.query(
      `UPDATE job_card SET damage_marks = $2::jsonb,
              checkin_signature = coalesce(checkin_signature, $3), checkin_signed_name = CASE WHEN checkin_signature IS NULL AND $3::text IS NOT NULL THEN $4 ELSE checkin_signed_name END,
              checkin_signed_at = CASE WHEN checkin_signature IS NULL AND $3::text IS NOT NULL THEN now() ELSE checkin_signed_at END,
              updated_at = now(), updated_by = $5, version = version + 1 WHERE id = $1`,
      [jobId, JSON.stringify(marks), sig || null, optStr(f.signed_name), ctx.userId]);
    await audit(c, ctx, "job_card", jobId, "checkin", { damage: marks, signed: !!sig }, job.branch_id);
  });
}

export const JOB_TYPE_LABEL: Record<string, string> = { service: "Service", repair: "Repair", warranty_comeback: "Warranty comeback", internal: "Internal", recovery: "Recovery", quick: "Quick job" };
/** Job types a user can choose on the job card (a quick job is made only from the quick job screen). */
export const JOB_TYPES_CHOOSABLE = ["service", "repair", "warranty_comeback", "internal", "recovery"];

/**
 * JC-08: the job type, and the original job for a warranty comeback (any branch, same car). Changed only while the
 * job is still in the workshop; a quick job keeps its type.
 */
async function setJobType(c: PoolClient, ctx: Ctx, job: { id: string; branch_id: string; vehicle_id: string; job_type: string; original_job_id: string | null; status: string }, type: unknown, originalNo: unknown) {
  const jt = str(type);
  if (!jt) return;
  if (!JOB_TYPES_CHOOSABLE.includes(jt)) throw invalid("Unknown job type.", { field: "job_type" });
  let originalJob: string | null = null;
  if (jt === "warranty_comeback") {
    const no = str(originalNo).toUpperCase();
    if (!no) throw invalid("Enter the original job number for a warranty comeback.", { field: "original_job_no" });
    const o = await c.query("SELECT job_id FROM vehicle_history($1) WHERE doc_no = $2", [job.vehicle_id, no]);
    if (!o.rowCount) throw invalid(`Job ${no} was not found for this car. Enter the job card number of the earlier visit.`, { field: "original_job_no" });
    if (o.rows[0].job_id === job.id) throw invalid("A comeback must point to an earlier job, not to this one.", { field: "original_job_no" });
    originalJob = o.rows[0].job_id;
  }
  if (jt === job.job_type && originalJob === (job.original_job_id ?? null)) return;
  if (job.job_type === "quick") throw invalid("A quick job keeps its type.");
  if (!JOB_EDITABLE.includes(job.status)) throw invalid(`The job type cannot be changed while the job is ${STATUS_LABEL[job.status]}.`);
  await c.query("UPDATE job_card SET job_type = $2, original_job_id = $3 WHERE id = $1", [job.id, jt, originalJob]);
  await audit(c, ctx, "job_card", job.id, "job_type", { job_type: { old: job.job_type, new: jt }, original_job_id: { old: job.original_job_id ?? null, new: originalJob } }, job.branch_id);
}

/** Adds one labelled check-in photo to the job card. */
export async function addCheckinPhoto(ctx: Ctx, jobId: string, label: string, file: { name: string; type: string; bytes: Buffer } | undefined) {
  const { PHOTO_LABELS } = await import("../checkin");
  if (!file) throw invalid("Take or choose the photo.");
  const l = PHOTO_LABELS.includes(label) ? label : "Other";
  const { saveAttachment } = await import("./purchasing");
  return withTx(ctx, async (c) => {
    const job = await lockJob(c, ctx, jobId, "edit");
    if (["closed", "cancelled"].includes(job.status)) throw invalid("This job is closed.");
    const n = (await c.query("SELECT count(*)::int n FROM attachment WHERE entity = 'job_checkin' AND entity_id = $1", [jobId])).rows[0].n;
    if (n >= 12) throw invalid("A job card keeps at most 12 check-in photos.");
    const ext = (file.name.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? "").toLowerCase();
    const id = await saveAttachment(c, ctx, job.branch_id, "job_checkin", jobId, { ...file, name: `${l}${ext}` });
    await audit(c, ctx, "job_card", jobId, "checkin_photo", { label: l }, job.branch_id);
    return id;
  });
}

export async function checkinPhotos(ctx: Ctx, jobId: string) {
  return withTx(ctx, async (c) => (await c.query(
    "SELECT a.id, a.file_name, a.mime, a.uploaded_at, u.full_name FROM attachment a LEFT JOIN app_user u ON u.id = a.uploaded_by WHERE a.entity = 'job_checkin' AND a.entity_id = $1 ORDER BY a.uploaded_at", [jobId])).rows);
}
