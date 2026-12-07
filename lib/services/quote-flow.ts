import type { PoolClient } from "pg";
import { datesSql, datesArgs, type ListDates } from "@/lib/list-dates";
import { linesFromForm, onLine } from "../line-form";
import { blockSql, toChunk } from "../paging";
import { Ctx, assertCan, can, canSee, fieldLevel, redact } from "../access";
import { withTx } from "../db";
import { forbidden, invalid, notFound } from "../errors";
import { audit } from "./audit";
import { getSetting } from "./settings";
import { addDaysLocal } from "./stock";
import { optStr, str } from "../validate";
import { D, r2, parseDec } from "../money";
import { addLineIn, ENQUIRY_QUOTABLE, JOB_EDITABLE, LINE_FIELDS, Q_FIELDS, QLINE_FIELDS, isBelowMargin } from "./jobs";
import { expireQuotations, quoteNo } from "./quotations";
import { history as approvalHistory } from "./workflow";

/**
 * Enquiry → quotation → job card as three steps (UAT walkthrough, 2 Dec).
 * The enquiry ends when the advisor presses Create quotation: an empty draft is made and the enquiry shows
 * Quotation created. The quotation is built, sent and answered on its own screen and in the Quotations list.
 * Once lines are approved, Create job card copies only the approved work onto the job card.
 */

/** Status shown for a quotation: the stored status, or Job card created once the job card was made from it. */
export function shownStatus(q: { id: string; status: string; source_job_quote?: string | null; has_job?: boolean }) {
  // The latest revision of an enquiry that already has its job card says so too (UAT, 3 Dec: it showed
  // "Approved, job card to create" or "Superseded" for a job that existed).
  if (q.source_job_quote && q.source_job_quote === q.id) return "job_card_created";
  if (q.has_job && ["approved", "partly_approved", "superseded"].includes(q.status)) return "job_card_created";
  return q.status;
}

/** Creates the draft quotation for an enquiry, or returns the one it has. The enquiry becomes Quotation created. */
export async function createQuotation(ctx: Ctx, enquiryId: string) {
  return withTx(ctx, async (c) => {
    const e = (await c.query("SELECT * FROM enquiry WHERE id = $1 FOR UPDATE", [enquiryId])).rows[0];
    if (!e) throw notFound("Enquiry");
    assertCan(ctx, "jobs", "edit", e.branch_id);
    const existing = (await c.query("SELECT id, doc_no FROM quotation WHERE enquiry_id = $1 ORDER BY revision DESC LIMIT 1", [enquiryId])).rows[0];
    if (existing) {
      if (["open", "booked"].includes(e.status)) await c.query("UPDATE enquiry SET status = 'quoted', updated_at = now(), version = version + 1 WHERE id = $1", [enquiryId]);
      return { id: existing.id as string, docNo: existing.doc_no as string, existing: true };
    }
    if (!ENQUIRY_QUOTABLE.includes(e.status)) throw invalid("This enquiry is closed.");
    if (!e.customer_id || !e.vehicle_id) throw invalid("Pick the customer and the car first.");
    const days = Number(await getSetting(c, "quotation.validity_days", e.branch_id, 7));
    const docNo = quoteNo(e.doc_no, 1);
    const r = await c.query(
      `INSERT INTO quotation (branch_id, enquiry_id, revision, doc_no, status, valid_until, created_by, updated_by)
       VALUES ($1,$2,1,$3,'draft',$4,$5,$5) RETURNING id`, [e.branch_id, enquiryId, docNo, addDaysLocal(days), ctx.userId]);
    await c.query("UPDATE enquiry SET status = 'quoted', updated_at = now(), updated_by = $2, version = version + 1 WHERE id = $1 AND status IN ('open','booked')", [enquiryId, ctx.userId]);
    // The customer's complaints fill in their standard work and parts (UAT, 2 Dec); the advisor changes them in the table.
    if (!(await c.query("SELECT 1 FROM job_line WHERE enquiry_id = $1 AND NOT removed", [enquiryId])).rowCount) {
      for (const name of requestsOf(e.service_asked, e.complaints)) {
        const cp = (await c.query("SELECT id, name_en FROM customer_complaint WHERE active AND lower(name_en) = lower($1) LIMIT 1", [name])).rows[0];
        if (cp) await addComplaintWorkIn(c, ctx, enquiryId, cp.id);
        // UAT, 3 Dec: a concern with no standard work no longer becomes an "outside work" line by itself.
        // The quotation lists it under "Concerns with no work yet" until the advisor adds the work for it.
      }
    }
    await audit(c, ctx, "quotation", r.rows[0].id, "create", { doc_no: docNo, enquiry: e.doc_no }, e.branch_id);
    return { id: r.rows[0].id as string, docNo, existing: false };
  });
}

/** The quotation for an enquiry (latest revision), if any. */
export async function quotationOfEnquiry(ctx: Ctx, enquiryId: string) {
  return withTx(ctx, async (c) => (await c.query("SELECT id, doc_no, status, revision FROM quotation WHERE enquiry_id = $1 ORDER BY revision DESC LIMIT 1", [enquiryId])).rows[0] ?? null);
}

const LIST_SQL = `
  WITH latest AS (
    SELECT DISTINCT ON (q.enquiry_id) q.* FROM quotation q ORDER BY q.enquiry_id, q.revision DESC
  )
  SELECT q.id, q.doc_no, q.revision, q.status, q.grand_total, q.approved_total, q.valid_until::text, q.created_at, q.branch_id, b.code branch_code,
         e.id enquiry_id, e.doc_no enquiry_no, e.status enquiry_status, e.service_asked, e.converted_job_id, j.doc_no job_no, j.source_quotation_id source_job_quote,
         c.customer_type, c.title, c.first_name, c.last_name, c.company_name, c.mobile, c.id customer_id,
         v.registered_in, v.plate_code, v.plate_number, v.make, v.model,
         (SELECT count(*) FROM quotation_line ql WHERE ql.quotation_id = q.id)::int line_count,
         CASE WHEN j.source_quotation_id = q.id OR (e.converted_job_id IS NOT NULL AND q.status IN ('approved','partly_approved','superseded')) THEN 'job_card_created' WHEN e.status = 'lost' AND q.status = 'superseded' THEN 'cancelled' ELSE q.status END shown
    FROM latest q JOIN enquiry e ON e.id = q.enquiry_id JOIN branch b ON b.id = q.branch_id
    LEFT JOIN customer c ON c.id = e.customer_id LEFT JOIN vehicle v ON v.id = e.vehicle_id LEFT JOIN job_card j ON j.id = e.converted_job_id
   WHERE e.doc_no NOT LIKE 'LEGACY-%'`;

/** Status filter chips of the Quotations list. "approved" means approved in full or in part, job card still to make. */
export const QUOTE_TABS: [string, string][] = [
  ["", "All"], ["draft", "Draft"], ["pending_internal_approval", "Waiting for manager"], ["ready_to_send", "Ready to send"], ["sent", "Sent"],
  ["approved", "Approved, job card to create"], ["job_card_created", "Job card created"], ["declined", "Declined"], ["expired", "Expired"], ["cancelled", "Cancelled"],
];

function statusWhere(status: string) {
  if (status === "approved") return "($1::text = '' AND x.shown IN ('approved','partly_approved'))";
  return "($1::text = '' OR x.shown = $1::text)";
}

/** Quotations list: one row per enquiry's quotation (its latest revision), newest first. */
export async function listQuotations(ctx: Ctx, status = "", q = "", offset = 0, dates?: ListDates) {
  if (!can(ctx, "customers", "view") && !can(ctx, "jobs", "view")) throw forbidden();
  const s = QUOTE_TABS.some(([k]) => k === status) ? status : "";
  const rows = await withTx(ctx, async (c) => {
    await expireQuotations(c);
    return (await c.query(
      `SELECT * FROM (${LIST_SQL}) x WHERE ${statusWhere(s)} AND ($2::text = '' OR concat_ws(' ', x.doc_no, x.enquiry_no, x.mobile, x.first_name, x.last_name, x.company_name,
              x.plate_code, x.plate_number, x.make, x.model, x.job_no) ILIKE '%' || $2 || '%') AND ${datesSql("x.created_at", 3)}
        ORDER BY x.created_at DESC ${blockSql(offset)}`, [s === "approved" ? "" : s, q.trim().slice(0, 80), ...datesArgs(dates)])).rows;
  });
  return toChunk(redact(ctx, rows.map((r) => ({ ...r, next: nextAction(r) })), { grand_total: "selling_price", approved_total: "selling_price" }, (r) => r.branch_id as string), offset);
}

export async function quotationCounts(ctx: Ctx): Promise<Record<string, number>> {
  if (!can(ctx, "customers", "view") && !can(ctx, "jobs", "view")) return {};
  const rows = await withTx(ctx, async (c) => (await c.query(`SELECT shown, count(*)::int n FROM (${LIST_SQL}) x GROUP BY shown`)).rows);
  const out: Record<string, number> = { "": 0, approved: 0 };
  for (const r of rows) {
    out[r.shown] = (out[r.shown] ?? 0) + r.n; out[""] += r.n;
    if (["approved", "partly_approved"].includes(r.shown)) out.approved += r.n;
  }
  return out;
}

/** What the advisor does next with a quotation, in plain words. */
export function nextAction(r: { shown: string; status: string; line_count: number; enquiry_status: string; converted_job_id?: string | null }) {
  if (r.converted_job_id) return "Open job card";
  switch (r.shown) {
    case "draft": return r.line_count ? "Change it and save again" : "Add the work";
    case "pending_internal_approval": return "Waiting for manager approval";
    case "ready_to_send": return "Send to customer";
    case "sent": return "Record the customer's answer";
    case "approved": case "partly_approved": return r.enquiry_status === "approved" ? "Create job card" : "—";
    case "declined": return "Customer declined";
    case "expired": case "superseded": return "Save a new revision";
    default: return "—";
  }
}

/** One quotation revision with its enquiry, the work lines, and every revision of the series. */
export async function getQuotationView(ctx: Ctx, qid: string) {
  return withTx(ctx, async (c) => {
    const q0 = (await c.query("SELECT * FROM quotation WHERE id = $1", [qid])).rows[0];
    if (!q0) throw notFound("Quotation");
    if (!can(ctx, "customers", "view", q0.branch_id) && !can(ctx, "jobs", "view", q0.branch_id)) throw forbidden();
    await expireQuotations(c, q0.enquiry_id);
    const quote = (await c.query("SELECT * FROM quotation WHERE id = $1", [qid])).rows[0];
    const revisions = (await c.query("SELECT id, revision, doc_no, status, grand_total, approved_total, sent_at, created_at FROM quotation WHERE enquiry_id = $1 ORDER BY revision DESC", [quote.enquiry_id])).rows;
    const job = (await c.query("SELECT j.id, j.doc_no, j.status, j.source_quotation_id FROM enquiry e JOIN job_card j ON j.id = e.converted_job_id WHERE e.id = $1", [quote.enquiry_id])).rows[0] ?? null;
    const qlines = (await c.query(
      `SELECT ql.*, jl.for_request, jl.line_type jl_type, jl.item_id::text link_item_id FROM quotation_line ql JOIN job_line jl ON jl.id = ql.job_line_id WHERE ql.quotation_id = $1 ORDER BY ql.line_no`, [qid])).rows;
    const approvals = await approvalHistory(c, "discount", qid);
    const b = quote.branch_id;
    return {
      quote: redact(ctx, [{ ...quote, shown: shownStatus({ ...quote, source_job_quote: job?.source_quotation_id, has_job: !!job && quote.revision === revisions[0]?.revision }) }], Q_FIELDS, () => b)[0],
      isLatest: revisions[0]?.id === qid,
      revisions: redact(ctx, revisions.map((r) => ({ ...r, shown: shownStatus({ ...r, source_job_quote: job?.source_quotation_id }) })), { grand_total: "selling_price", approved_total: "selling_price" }, () => b),
      job,
      lines: redact(ctx, qlines, QLINE_FIELDS, () => b),
      approvals,
    };
  });
}

/** Changes a line the customer has not approved yet: quantity or hours, price, discount, and what it is for. */
/**
 * The line edits sent with Save quotation (UAT, 2 Dec: no Save button on each line). Fields are named
 * ln.<line id>.<field>; a line that did not change is left alone.
 */
export async function updateLinesFromForm(ctx: Ctx, f: Record<string, unknown>) {
  let belowMargin = false;
  for (const [id, lf] of linesFromForm(f, ["qty", "unit_price", "discount_amount", "for_request", "description", "pick"])) {
    try { belowMargin = (await updateLine(ctx, id, lf)).belowMargin || belowMargin; }
    catch (e) { onLine((await withTx(ctx, async (c) => (await c.query("SELECT line_no FROM job_line WHERE id = $1", [id])).rows[0]))?.line_no, e); }
  }
  return { belowMargin };
}

export async function updateLine(ctx: Ctx, lineId: string, f: Record<string, unknown>) {
  return withTx(ctx, async (c) => {
    const line = (await c.query("SELECT * FROM job_line WHERE id = $1 FOR UPDATE", [lineId])).rows[0];
    if (!line || line.removed) throw notFound("Line");
    const owner = await lockLineOwner(c, ctx, line);
    if (line.approval_status !== "pending") throw invalid("The customer has answered this line already. Add the change as a new line.");
    if (D(line.issued_qty).gt(0)) throw invalid("Parts were issued on this line. Return them to the store first.");
    // UAT, 3 Dec: any line not answered yet, the ones brought from the enquiry too, can be switched to another
    // work or part. The new one's name, price, standard hours and VAT come from its master, as when it is added.
    const cur = line.service_id ? `svc:${line.service_id}` : line.item_id ? `item:${line.item_id}` : "outside";
    const pick = str(f.pick);
    let swap: { type: string; serviceId: string | null; itemId: string | null; name: string; price: string; hours: string | null; vat: string } | null = null;
    if (pick && pick !== cur) {
      if ((await c.query("SELECT 1 FROM stock_commitment WHERE job_line_id = $1 AND status = 'active'", [lineId])).rowCount) throw invalid("Stock is held for this line. Remove the line and add the new one instead.");
      if (pick.startsWith("svc:")) {
        const s = (await c.query("SELECT * FROM service WHERE id = $1 AND active", [pick.slice(4)])).rows[0];
        if (!s) throw invalid("Service not found.");
        swap = { type: "labour", serviceId: s.id, itemId: null, name: s.name_en, price: s.labour_rate, hours: s.standard_hours, vat: s.vat_code };
      } else if (pick.startsWith("item:")) {
        const i = (await c.query("SELECT * FROM item WHERE id = $1 AND active", [pick.slice(5)])).rows[0];
        if (!i) throw invalid("Part not found.");
        swap = { type: line.line_type === "consumable" ? "consumable" : "part", serviceId: null, itemId: i.id, name: `${i.part_no} ${i.description}`, price: i.list_price, hours: null, vat: i.vat_code };
      } else if (pick === "outside") {
        swap = { type: "outside", serviceId: null, itemId: null, name: line.description, price: D(line.unit_price).toFixed(2), hours: null, vat: line.vat_code };
      } else throw invalid("Choose the work or part.");
      if (swap.price === null || swap.price === undefined) swap.price = D(line.unit_price).toFixed(2);
    }
    const lineType: string = swap?.type ?? line.line_type;
    // The quantity typed wins; a service picked in place of the old line brings its standard hours otherwise.
    const qtyTyped = str(f.qty) && !D(str(f.qty)).eq(line.qty);
    const qty = qtyTyped ? parseDec(f.qty, "Quantity", { min: "0.001", dp: 3 }) : swap?.hours ? D(swap.hours) : D(line.qty);
    let unitPrice = swap ? D(swap.price) : D(line.unit_price);
    if (str(f.unit_price) && !D(str(f.unit_price)).eq(line.unit_price) && !D(str(f.unit_price)).eq(unitPrice)) {
      if (fieldLevel(ctx, "selling_price", owner.branchId) !== "edit" && lineType !== "outside") throw forbidden("You cannot change the selling price.");
      unitPrice = parseDec(f.unit_price, "Unit price", { min: 0, dp: 2 });
    }
    const discount = "discount_amount" in f && str(f.discount_amount) !== "" ? parseDec(f.discount_amount, "Discount", { min: 0, dp: 2 }) : D(line.discount_amount);
    if (!discount.eq(line.discount_amount) && fieldLevel(ctx, "discount", owner.branchId) !== "edit") throw forbidden("You cannot give a discount.");
    if (discount.gt(r2(qty.mul(unitPrice)))) throw invalid("Discount cannot be more than the line amount.");
    // UAT, 3 Dec: the description of every line can be changed, not only outside work. A line switched to another
    // work or part takes the new one's name unless a new description was typed as well.
    const typed = str(f.description) && str(f.description) !== line.description ? str(f.description).slice(0, 300) : null;
    const description = typed ?? (swap ? swap.name : line.description);
    const forRequest = "for_request" in f ? optStr(f.for_request)?.slice(0, 200) ?? null : line.for_request;
    const itemId = swap ? swap.itemId : line.item_id;
    const below = await isBelowMargin(c, owner.branchId, itemId, qty.toString(), unitPrice.toFixed(2), discount.toFixed(2));
    const priced = !qty.eq(line.qty) || !unitPrice.eq(line.unit_price) || !discount.eq(line.discount_amount) || description !== line.description || !!swap;
    // Nothing changed (the lines are sent with every Save quotation): leave the line as it is.
    if (!priced && forRequest === line.for_request) return { cancelled: [] as string[], belowMargin: !!line.below_margin };
    await c.query(
      `UPDATE job_line SET qty = $2, unit_price = $3, discount_amount = $4, description = $5, for_request = $6, below_margin = $7, version = version + 1 WHERE id = $1`,
      [lineId, qty.toFixed(3), unitPrice.toFixed(2), discount.toFixed(2), description, forRequest, below]);
    if (swap) await c.query("UPDATE job_line SET line_type = $2, service_id = $3, item_id = $4, standard_hours = $5, vat_code = $6 WHERE id = $1",
      [lineId, swap.type, swap.serviceId, swap.itemId, swap.hours, swap.vat]);
    // A priced change makes an open quotation that lists this line out of date: it is withdrawn so a new one is saved.
    const cancelled = priced ? await withdrawQuotesListing(c, lineId) : [];
    await audit(c, ctx, "job_line", lineId, "update", { qty: qty.toFixed(3), unit_price: unitPrice.toFixed(2), discount: discount.toFixed(2), for_request: forRequest, description, ...(swap ? { switched_to: pick } : {}), quotations_cancelled: cancelled }, owner.branchId);
    return { cancelled, belowMargin: below };
  });
}

async function lockLineOwner(c: PoolClient, ctx: Ctx, line: { job_card_id: string | null; enquiry_id: string }) {
  if (line.job_card_id) {
    const j = (await c.query("SELECT * FROM job_card WHERE id = $1 FOR UPDATE", [line.job_card_id])).rows[0];
    assertCan(ctx, "jobs", "edit", j.branch_id);
    if (!JOB_EDITABLE.includes(j.status)) throw invalid("Lines cannot be changed at this job status.");
    return { branchId: j.branch_id as string };
  }
  const e = (await c.query("SELECT * FROM enquiry WHERE id = $1 FOR UPDATE", [line.enquiry_id])).rows[0];
  assertCan(ctx, "jobs", "edit", e.branch_id);
  if (!ENQUIRY_QUOTABLE.includes(e.status)) throw invalid("This enquiry is closed.");
  return { branchId: e.branch_id as string };
}

async function withdrawQuotesListing(c: PoolClient, lineId: string) {
  // An empty draft lists nothing; a quotation that is filled in and still open is withdrawn.
  const qs = (await c.query(
    `SELECT q.id, q.doc_no FROM quotation q WHERE q.status IN ('draft','pending_internal_approval','ready_to_send','sent')
        AND EXISTS (SELECT 1 FROM quotation_line ql WHERE ql.quotation_id = q.id AND ql.job_line_id = $1) FOR UPDATE`, [lineId])).rows;
  if (!qs.length) return [] as string[];
  const ids = qs.map((q) => q.id);
  await c.query("UPDATE quotation SET status = 'superseded', updated_at = now(), version = version + 1 WHERE id = ANY($1::uuid[])", [ids]);
  await c.query("UPDATE approval_request SET status = 'recalled', decided_at = now() WHERE doc_type = 'discount' AND status = 'pending' AND doc_id = ANY($1::uuid[])", [ids]);
  return qs.map((q) => q.doc_no as string);
}

/**
 * The single "Work or part" dropdown of the line table (UAT, 2 Dec: no separate Add buttons). Its value is
 * svc:<service id> for labour, item:<item id> for a part, or outside for outside work.
 */
export function parsePick(f: Record<string, unknown>): Record<string, unknown> {
  const pick = str(f.pick);
  const rest = { ...f };
  delete rest.pick;
  if (pick.startsWith("svc:")) return { ...rest, line_type: "labour", service_id: pick.slice(4) };
  if (pick.startsWith("item:")) return { ...rest, line_type: "part", item_id: pick.slice(5) };
  if (pick === "outside") {
    if (!str(f.description)) throw invalid("Describe the outside work.", { field: "description" });
    return { ...rest, line_type: "outside" };
  }
  if (f.line_type) return rest;
  throw invalid("Choose the work or part.", { field: "pick" });
}

/** The customer's request and each complaint as separate entries, for the "For customer request" column. */
/** A short title for an enquiry from its complaints: the first two, at most 120 characters. */
export function summaryOf(complaints: string) {
  const parts = complaints.split(/\.\s+|[\n;]+/).map((x) => x.trim().replace(/\.$/, "")).filter(Boolean);
  const t = parts.slice(0, 2).join(", ") + (parts.length > 2 ? ` +${parts.length - 2} more` : "");
  return t.length > 120 ? `${t.slice(0, 117)}...` : t;
}

export function requestsOf(asked?: string | null, complaints?: string | null) {
  // An enquiry made from complaints alone has its title taken from them: list the complaints, not the title too.
  if (asked && complaints && asked === summaryOf(complaints)) asked = null;
  // Third UAT report: a comma stays inside one concern ("noise when turning, worse in the morning" is one concern).
  const out = [asked ?? "", ...(complaints ?? "").split(/\.\s+|[\n;]+/)].map((x) => x.trim().replace(/\.$/, "")).filter(Boolean);
  return [...new Set(out)].slice(0, 30);
}

/**
 * The standard work for a complaint: its suggested service and its standard parts, each line marked as being for
 * that complaint. Lines already there for the same complaint are not added twice. Returns how many were added.
 */
export async function addComplaintWorkIn(c: PoolClient, ctx: Ctx, enquiryId: string, complaintId: string) {
  const cp = (await c.query("SELECT * FROM customer_complaint WHERE id = $1 AND active", [complaintId])).rows[0];
  if (!cp) throw notFound("Complaint");
  const have = (await c.query("SELECT service_id, item_id FROM job_line WHERE enquiry_id = $1 AND NOT removed AND for_request = $2", [enquiryId, cp.name_en])).rows;
  const owner = { kind: "enquiry" as const, id: enquiryId };
  let n = 0;
  if (cp.service_id && !have.some((h) => h.service_id === cp.service_id)) {
    await addLineIn(c, ctx, owner, { line_type: "labour", service_id: cp.service_id, for_request: cp.name_en }); n++;
  }
  const parts = (await c.query("SELECT cp.item_id, cp.qty, i.item_type FROM complaint_part cp JOIN item i ON i.id = cp.item_id WHERE cp.complaint_id = $1 AND cp.active AND i.active ORDER BY i.part_no", [complaintId])).rows;
  for (const p of parts) {
    if (have.some((h) => h.item_id === p.item_id)) continue;
    await addLineIn(c, ctx, owner, { line_type: "part", item_id: p.item_id, qty: String(p.qty), for_request: cp.name_en }); n++;
  }
  return n;
}

/** Quotation screen: "Add the standard work for a complaint". */
export async function addComplaintWork(ctx: Ctx, enquiryId: string, complaintId: string) {
  return withTx(ctx, (c) => addComplaintWorkIn(c, ctx, enquiryId, complaintId));
}

/**
 * Puts a customer's concern off to a later visit, or brings it back (UAT retest, 3 Dec). The wording stays in the
 * enquiry; a deferred concern gets no work on this quotation. A concern that already has live work cannot be deferred.
 */
export async function deferConcern(ctx: Ctx, enquiryId: string, concern: string, on: boolean) {
  return withTx(ctx, async (c) => {
    const e = (await c.query("SELECT id, branch_id, complaints, service_asked, deferred_concerns FROM enquiry WHERE id = $1 FOR UPDATE", [enquiryId])).rows[0];
    if (!e) throw notFound("Enquiry");
    assertCan(ctx, "jobs", "edit", e.branch_id);
    const name = requestsOf(null, e.complaints).find((x) => x.toLowerCase() === concern.trim().toLowerCase());
    if (!name) throw invalid("That concern is not on this enquiry.");
    if (on && (await c.query("SELECT 1 FROM job_line WHERE enquiry_id = $1 AND NOT removed AND lower(for_request) = lower($2)", [enquiryId, name])).rowCount)
      throw invalid(`"${name}" already has work on the quotation. Remove that work first, or keep the concern.`);
    const list = (e.deferred_concerns as string[]).filter((x) => x.toLowerCase() !== name.toLowerCase());
    if (on) list.push(name);
    await c.query("UPDATE enquiry SET deferred_concerns = $2, updated_at = now(), updated_by = $3, version = version + 1 WHERE id = $1", [enquiryId, list, ctx.userId]);
    await audit(c, ctx, "enquiry", enquiryId, on ? "concern_deferred" : "concern_restored", { concern: name }, e.branch_id);
    return name;
  });
}

/**
 * Links a line on the quotation to one of the enquiry's concerns (third UAT report: older lines had no link).
 * Only what the line is for changes, so the quotation already saved or sent stays as it is.
 */
export async function linkLineToConcern(ctx: Ctx, enquiryId: string, lineId: string, concern: string) {
  const e = await withTx(ctx, async (c) => (await c.query("SELECT id, branch_id, complaints FROM enquiry WHERE id = $1", [enquiryId])).rows[0]);
  if (!e) throw notFound("Enquiry");
  assertCan(ctx, "jobs", "edit", e.branch_id);
  const name = requestsOf(null, e.complaints).find((x) => x.toLowerCase() === concern.trim().toLowerCase());
  if (!name) throw invalid("That concern is not on this enquiry.");
  const ok = await withTx(ctx, async (c) => (await c.query("SELECT 1 FROM job_line WHERE id = $1 AND enquiry_id = $2 AND NOT removed", [lineId, enquiryId])).rowCount);
  if (!ok) throw invalid("That line is not on this quotation.");
  await updateLine(ctx, lineId, { for_request: name });
  return name;
}

/** Complaints that have standard work set up (a suggested service or parts), for the quotation screen. */
export async function complaintsWithWork(ctx: Ctx) {
  return withTx(ctx, async (c) => (await c.query(
    `SELECT cc.id, cc.group_name, cc.name_en FROM customer_complaint cc WHERE cc.active
        AND (cc.service_id IS NOT NULL OR EXISTS (SELECT 1 FROM complaint_part p WHERE p.complaint_id = cc.id AND p.active)) ORDER BY cc.group_name, cc.sort, cc.name_en`)).rows as { id: string; group_name: string; name_en: string }[]);
}
