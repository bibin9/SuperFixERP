import { getSetting } from "@/lib/services/settings";
import { Ctx, canAnywhere } from "../access";
import { withTx } from "../db";
import { missingPunches, listDevices } from "./punch-devices";

export async function shellData(ctx: Ctx) {
  return withTx(ctx, async (c) => {
    const branches = (await c.query("SELECT id, code, name_en FROM branch WHERE id = ANY($1) ORDER BY code", [ctx.branchIds])).rows;
    const pending = canAnywhere(ctx, "approvals", "view")
      ? Number((await c.query(
        `SELECT count(*) n FROM approval_task t JOIN approval_request r ON r.id = t.request_id
          WHERE t.status = 'pending' AND r.status = 'pending' AND t.seq = r.current_seq AND r.requested_by <> $1
            AND (t.approver_user_id = $1 OR t.backup_user_id = $1 OR EXISTS (SELECT 1 FROM user_branch_role ubr WHERE ubr.user_id = $1 AND ubr.role_id = t.approver_role_id AND (ubr.branch_id = t.approver_branch_id OR ubr.branch_id IS NULL)))`,
        [ctx.userId])).rows[0].n)
      : 0;
    const b = ctx.currentBranchId;
    const lowStock = b && canAnywhere(ctx, "stock", "view") ? Number((await c.query(
      `SELECT count(*) n FROM item_branch ib LEFT JOIN stock_balance sb ON sb.item_id = ib.item_id AND sb.branch_id = ib.branch_id
        WHERE ib.branch_id = $1 AND ib.reorder_level > 0 AND coalesce(sb.on_hand - sb.committed - sb.reserved, 0) <= ib.reorder_level`, [b])).rows[0].n) : 0;
    const lateJobs = b && (canAnywhere(ctx, "workshop", "view") || canAnywhere(ctx, "jobs", "view")) ? Number((await c.query(
      `SELECT count(*) n FROM job_card WHERE branch_id = $1 AND promised_at < now() AND status NOT IN ('ready','delivered','invoiced','closed','cancelled')`, [b])).rows[0].n) : 0;
    const keyDrops = b && canAnywhere(ctx, "customers", "view") ? Number((await c.query("SELECT count(*) n FROM key_drop WHERE branch_id = $1 AND status = 'waiting'", [b])).rows[0].n) : 0;
    const ps = Number(await getSetting(c, "lists.page_size", b ?? null, 25));
    const pageSize = [10, 25, 50, 100, 200].includes(ps) ? ps : 25;
    return { branches, pending, lowStock, lateJobs, keyDrops, pageSize };
  });
}

/** Home dashboard figures for the current branch (or all branches for owner/HQ). */
export async function dashboard(ctx: Ctx, scope: "current" | "all") {
  return withTx(ctx, async (c) => {
    const b = scope === "all" ? null : ctx.currentBranchId;
    const byStatus = (await c.query(
      `SELECT status, count(*) n FROM job_card WHERE ($1::uuid IS NULL OR branch_id = $1) AND status NOT IN ('closed','cancelled') GROUP BY status`, [b])).rows;
    const late = (await c.query(
      `SELECT j.id, j.doc_no, j.status, j.promised_at, br.code FROM job_card j JOIN branch br ON br.id = j.branch_id
        WHERE ($1::uuid IS NULL OR j.branch_id = $1) AND j.promised_at < now() AND j.status NOT IN ('ready','delivered','invoiced','closed','cancelled') ORDER BY j.promised_at LIMIT 10`, [b])).rows;
    const enq = (await c.query(
      `SELECT count(*) FILTER (WHERE status IN ('open','booked')) open, count(*) FILTER (WHERE status IN ('open','booked','quoted') AND follow_up_at < now()) overdue,
              count(*) FILTER (WHERE status = 'quoted') quoted, count(*) FILTER (WHERE status = 'approved') approved FROM enquiry WHERE ($1::uuid IS NULL OR branch_id = $1)`, [b])).rows[0];
    const sales = (await c.query(
      `SELECT coalesce(sum(taxable_total),0) net, coalesce(sum(grand_total - paid_amount),0) open FROM sales_invoice WHERE ($1::uuid IS NULL OR branch_id = $1) AND doc_date = (now() AT TIME ZONE 'Asia/Dubai')::date`, [b])).rows[0];
    return { byStatus, late, enq, sales };
  });
}

const NOT_DONE = "('ready','delivered','invoiced','closed','cancelled')";

/**
 * "My day": the short lists a front-office person works through, each row with its next step.
 * Current branch only (all branches for owner/HQ when they choose). Rows are limited to what the user may open.
 */
export async function myDay(ctx: Ctx, scope: "current" | "all") {
  const seesEnq = canAnywhere(ctx, "customers", "view");
  const seesJobs = canAnywhere(ctx, "jobs", "view");
  return withTx(ctx, async (c) => {
    const b = scope === "all" ? null : ctx.currentBranchId;
    const who = `c.customer_type, c.title, c.first_name, c.last_name, c.company_name, c.id cust_id`; // cust_id: the name links to the profile (client, 7 Dec)
    const callBack = seesEnq ? (await c.query(
      `SELECT e.id, e.doc_no, e.service_asked, e.follow_up_at, e.contact_name, e.customer_id, ${who},
              (e.follow_up_at < now()) overdue
         FROM enquiry e LEFT JOIN customer c ON c.id = e.customer_id
        WHERE ($1::uuid IS NULL OR e.branch_id = $1) AND e.status IN ('open','booked') AND e.doc_no NOT LIKE 'LEGACY-%'
          AND e.follow_up_at < ((now() AT TIME ZONE 'Asia/Dubai')::date + 1) AT TIME ZONE 'Asia/Dubai'
        ORDER BY e.follow_up_at LIMIT 8`, [b])).rows : [];
    const waiting = seesEnq ? (await c.query(
      `SELECT q.id, q.doc_no, q.sent_at, q.grand_total, q.enquiry_id, j.id job_id, j.doc_no job_no, v.make, v.model, v.model_year, ${who}
         FROM quotation q JOIN enquiry e ON e.id = q.enquiry_id LEFT JOIN job_card j ON j.id = q.job_card_id
         JOIN customer c ON c.id = e.customer_id LEFT JOIN vehicle v ON v.id = e.vehicle_id
        WHERE ($1::uuid IS NULL OR e.branch_id = $1) AND q.status = 'sent' ORDER BY q.sent_at LIMIT 8`, [b])).rows : [];
    const toCreate = seesEnq ? (await c.query(
      `SELECT e.id, e.doc_no, e.service_asked, v.make, v.model, ${who}
         FROM enquiry e JOIN customer c ON c.id = e.customer_id LEFT JOIN vehicle v ON v.id = e.vehicle_id
        WHERE ($1::uuid IS NULL OR e.branch_id = $1) AND e.status = 'approved' ORDER BY e.updated_at LIMIT 8`, [b])).rows : [];
    const ready = seesJobs ? (await c.query(
      `SELECT j.id, j.doc_no, j.ready_at, v.make, v.model, v.model_year, ${who},
              (EXISTS (SELECT 1 FROM sales_invoice i WHERE i.job_card_id = j.id AND i.status <> 'cancelled') OR EXISTS (SELECT 1 FROM sales_invoice_job x WHERE x.job_card_id = j.id)) invoiced
         FROM job_card j JOIN customer c ON c.id = j.customer_id JOIN vehicle v ON v.id = j.vehicle_id
        WHERE ($1::uuid IS NULL OR j.branch_id = $1) AND j.status IN ('ready','invoiced') AND j.delivered_at IS NULL ORDER BY j.ready_at NULLS LAST LIMIT 8`, [b])).rows : [];
    const late = seesJobs ? (await c.query(
      `SELECT j.id, j.doc_no, j.promised_at, j.status, v.make, v.model, ${who}
         FROM job_card j JOIN customer c ON c.id = j.customer_id JOIN vehicle v ON v.id = j.vehicle_id
        WHERE ($1::uuid IS NULL OR j.branch_id = $1) AND j.promised_at < now() AND j.status NOT IN ${NOT_DONE} ORDER BY j.promised_at LIMIT 8`, [b])).rows : [];
    return { callBack, waiting, toCreate, ready, late };
  });
}

export type Alert = { group: string; text: string; sub?: string; href: string; tone: "r" | "a" | "b" };

/**
 * The bell in the top bar: each person sees only the alerts their permissions cover, for the branch they are on
 * (staff documents are company-wide, for HR). Same sources as the screens they link to.
 */
export async function alertsFor(ctx: Ctx): Promise<Alert[]> {
  const out = await branchAlerts(ctx);
  const miss = await missingPunches(ctx);
  if (miss.length) out.push({ group: "Attendance", text: `${miss.length} missing punch${miss.length === 1 ? "" : "es"} to fix`, sub: "Punched in but not out in the last 7 days", href: "/hr/attendance#missing", tone: "a" });
  if (canAnywhere(ctx, "hr", "edit")) {
    const off = (await listDevices(ctx)).filter((d) => d.active && !d.online && d.manage);
    if (off.length) out.push({ group: "Attendance", text: `${off.length} punching machine${off.length === 1 ? "" : "s"} offline`, sub: off.slice(0, 4).map((d) => d.code).join(", "), href: "/hr/machines", tone: "a" });
  }
  return out;
}

async function branchAlerts(ctx: Ctx): Promise<Alert[]> {
  const b = ctx.currentBranchId;
  return withTx(ctx, async (c) => {
    const out: Alert[] = [];
    if (b && canAnywhere(ctx, "stock", "view")) {
      for (const r of (await c.query(
        `SELECT i.part_no, i.description, coalesce(sb.on_hand - sb.committed - sb.reserved, 0) free, ib.reorder_level
           FROM item_branch ib JOIN item i ON i.id = ib.item_id LEFT JOIN stock_balance sb ON sb.item_id = ib.item_id AND sb.branch_id = ib.branch_id
          WHERE ib.branch_id = $1 AND ib.reorder_level > 0 AND coalesce(sb.on_hand - sb.committed - sb.reserved, 0) <= ib.reorder_level
          ORDER BY coalesce(sb.on_hand - sb.committed - sb.reserved, 0) / ib.reorder_level, i.part_no LIMIT 8`, [b])).rows)
        out.push({ group: "Stock running low", text: r.description, sub: `${Number(r.free)} free · reorder level ${Number(r.reorder_level)}`, href: "/stock/reorder", tone: Number(r.free) <= 0 ? "r" : "a" });
    }
    if (b && (canAnywhere(ctx, "workshop", "view") || canAnywhere(ctx, "jobs", "view"))) {
      for (const r of (await c.query(
        `SELECT j.id, j.doc_no, v.make || ' ' || v.model car FROM job_card j JOIN vehicle v ON v.id = j.vehicle_id
          WHERE j.branch_id = $1 AND j.promised_at < now() AND j.status NOT IN ('ready','delivered','invoiced','closed','cancelled')
          ORDER BY j.promised_at LIMIT 8`, [b])).rows)
        out.push({ group: "Running late", text: `${r.doc_no} · ${r.car}`, sub: "Past the promised time: send the customer a new time", href: `/jobs/${r.id}#newtime`, tone: "r" });
    }
    // Work given to me that I have not clocked in on yet (any branch I work at), one alert per job card. Extra work the
    // customer has just approved is called out (UAT, 3 Dec): the technician can resume at once from My jobs.
    for (const r of (await c.query(
      `SELECT j.id, j.doc_no, v.make || ' ' || v.model car, string_agg(l.description, ', ' ORDER BY l.line_no) work, bool_or(l.extra_work) extra
         FROM job_line l JOIN job_card j ON j.id = l.job_card_id JOIN vehicle v ON v.id = j.vehicle_id
        WHERE NOT l.removed AND l.approval_status = 'approved' AND j.status IN ('approved','awaiting_parts','in_progress')
          AND (l.technician_id = $1 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $1))
          AND NOT EXISTS (SELECT 1 FROM time_event t WHERE t.job_line_id = l.id AND t.technician_id = $1)
        GROUP BY j.id, j.doc_no, v.make, v.model ORDER BY j.doc_no LIMIT 8`, [ctx.userId])).rows)
      out.push(r.extra
        ? { group: "Customer approved extra work", text: `${r.doc_no} · ${r.car}`, sub: `${String(r.work).slice(0, 80)}: open My jobs and tap Clock in`, href: "/my-jobs", tone: "b" }
        : { group: "New work for you", text: `${r.doc_no} · ${r.car}`, sub: `${String(r.work).slice(0, 80)}: open My jobs and clock in`, href: "/my-jobs", tone: "b" });
    // The branch user hears about the approval too: who it went to, or that it still needs a technician.
    if (b && (canAnywhere(ctx, "workshop", "edit") || canAnywhere(ctx, "jobs", "edit"))) {
      for (const r of (await c.query(
        `SELECT j.id, j.doc_no, v.make || ' ' || v.model car, string_agg(DISTINCT l.description, ', ') work,
                string_agg(DISTINCT u.full_name, ', ') techs, bool_or(l.technician_id IS NULL AND NOT EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id)) unassigned
           FROM job_line l JOIN job_card j ON j.id = l.job_card_id JOIN vehicle v ON v.id = j.vehicle_id
           LEFT JOIN LATERAL (SELECT l.technician_id tid UNION SELECT a.technician_id FROM job_assignment a WHERE a.job_line_id = l.id) t ON true
           LEFT JOIN app_user u ON u.id = t.tid
          WHERE j.branch_id = $1 AND l.extra_work AND NOT l.removed AND l.approval_status = 'approved' AND l.line_type IN ('labour','outside')
            AND j.status IN ('approved','awaiting_parts','in_progress')
            AND NOT EXISTS (SELECT 1 FROM time_event e WHERE e.job_line_id = l.id)
          GROUP BY j.id, j.doc_no, v.make, v.model ORDER BY j.doc_no LIMIT 8`, [b])).rows)
        out.push({ group: "Customer approved extra work", text: `${r.doc_no} · ${r.car}`,
          sub: `${String(r.work).slice(0, 80)}. ${r.unassigned ? "Assign a technician" : `${r.techs} told to carry on`}`, href: `/jobs/${r.id}#workshop`, tone: r.unassigned ? "a" : "b" });
    }
    // Extra work a technician found, waiting for the advisor to quote it to the customer.
    if (b && canAnywhere(ctx, "jobs", "edit")) {
      for (const r of (await c.query(
        `SELECT j.id, j.doc_no, v.make || ' ' || v.model car, x.description, u.full_name tech
           FROM extra_work_report x JOIN job_card j ON j.id = x.job_card_id JOIN vehicle v ON v.id = j.vehicle_id LEFT JOIN app_user u ON u.id = x.reported_by
          WHERE x.branch_id = $1 AND x.status = 'open' ORDER BY x.reported_at LIMIT 8`, [b])).rows)
        out.push({ group: "Extra work found", text: `${r.doc_no} · ${r.car}`, sub: `${r.tech ?? "Technician"}: ${String(r.description).slice(0, 80)}. Quote it to the customer`, href: `/jobs/${r.id}#extra`, tone: "a" });
    }
    // Assigned work nobody has clocked in on after the set minutes: the advisor and foreman should check.
    if (b && (canAnywhere(ctx, "workshop", "edit") || canAnywhere(ctx, "jobs", "edit"))) {
      const mins = Number(await getSetting(c, "workshop.start_alert_minutes", b, 30));
      for (const r of (await c.query(
        `SELECT j.id, j.doc_no, v.make || ' ' || v.model car, string_agg(DISTINCT u.full_name, ', ') techs, max(a.assigned_at) assigned_at
           FROM job_assignment a JOIN job_line l ON l.id = a.job_line_id JOIN job_card j ON j.id = l.job_card_id JOIN vehicle v ON v.id = j.vehicle_id JOIN app_user u ON u.id = a.technician_id
          WHERE j.branch_id = $1 AND NOT l.removed AND j.status IN ('approved','in_progress') AND a.assigned_at < now() - make_interval(mins => $2)
            AND NOT EXISTS (SELECT 1 FROM time_event t WHERE t.job_line_id = l.id)
          GROUP BY j.id, j.doc_no, v.make, v.model ORDER BY max(a.assigned_at) LIMIT 8`, [b, mins])).rows)
        out.push({ group: "Assigned but not started", text: `${r.doc_no} · ${r.car}`, sub: `${r.techs} not clocked in after ${mins} minutes`, href: `/jobs/${r.id}#workshop`, tone: "a" });
    }
    // WF-07: approvals waiting past their reminder time, including ones escalated to me.
    if (canAnywhere(ctx, "approvals", "view")) {
      const { ELIGIBLE_SQL } = await import("./workflow");
      for (const r of (await c.query(
        `SELECT r.doc_ref, r.doc_type, t.step_name, t.created_at, (t.escalate_after <= now()) escalated FROM approval_task t JOIN approval_request r ON r.id = t.request_id
          WHERE t.status = 'pending' AND r.status = 'pending' AND t.seq = r.current_seq AND t.remind_after <= now() AND ${ELIGIBLE_SQL}
          ORDER BY t.created_at LIMIT 8`, [ctx.userId])).rows)
        out.push({ group: "Approvals waiting too long", text: `${r.doc_ref} · ${String(r.doc_type).replace(/_/g, " ")}`,
          sub: `${r.step_name}, waiting since ${new Date(r.created_at).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}${r.escalated ? " · escalated" : ""}`, href: "/approvals", tone: "r" });
    }
    // Complaints with me that are past their close-by date (OT-03).
    for (const r of (await c.query(
      `SELECT k.id, k.doc_no, k.description FROM complaint_case k WHERE k.owner_id = $1 AND k.status <> 'closed' AND k.due_date < current_date ORDER BY k.due_date LIMIT 8`, [ctx.userId])).rows)
      out.push({ group: "Complaints past their date", text: r.doc_no, sub: String(r.description).slice(0, 80), href: `/complaints/${r.id}`, tone: "r" });
    if (b && canAnywhere(ctx, "customers", "view")) {
      for (const r of (await c.query("SELECT id, doc_no, name, plate_number FROM key_drop WHERE branch_id = $1 AND status = 'waiting' ORDER BY created_at LIMIT 8", [b])).rows)
        out.push({ group: "Keys dropped after hours", text: `${r.name} · ${r.plate_number}`, sub: `${r.doc_no}: check the car in`, href: `/workshop/keys/${r.id}`, tone: "b" });
    }
    if (b && canAnywhere(ctx, "jobs", "view")) {
      for (const r of (await c.query(
        `SELECT f.rating, j.doc_no FROM job_feedback f JOIN job_card j ON j.id = f.job_card_id
          WHERE f.branch_id = $1 AND f.rating <= 2 AND f.followed_up_at IS NULL ORDER BY f.answered_at DESC LIMIT 5`, [b])).rows)
        out.push({ group: "Unhappy customers", text: `${r.doc_no} rated ${r.rating} of 5`, sub: "Call the customer and write what was done", href: "/feedback?f=low", tone: "r" });
    }
    if (canAnywhere(ctx, "hr", "view")) {
      for (const r of (await c.query(
        `SELECT e.id, e.first_name || ' ' || e.last_name full_name, r.kind, lv.name_en doc_label, r.data->>'doc_type' doc_type, (r.expiry_date - current_date) days_left
           FROM employee_record r JOIN employee e ON e.id = r.employee_id
           LEFT JOIN lookup_value lv ON lv.list = 'hr_document_type' AND lv.code = r.data->>'doc_type'
          WHERE r.status = 'active' AND e.status = 'active' AND r.expiry_date IS NOT NULL AND r.expiry_date <= current_date + 30
            AND (r.data->>'renewal_started') IS NULL
          ORDER BY r.expiry_date LIMIT 8`)).rows) {
        const left = Number(r.days_left);
        const what = r.kind === "document" ? r.doc_label ?? r.doc_type : r.kind === "visa" ? "Visa" : r.kind === "insurance" ? "Insurance" : r.kind;
        out.push({ group: "Staff documents expiring", text: `${r.full_name} · ${what}`, sub: left < 0 ? `Expired ${-left} days ago` : `Expires in ${left} days`, href: "/hr#expiring", tone: left <= 7 ? "r" : "a" });
      }
    }
    return out;
  });
}

/**
 * Procurement Home counts at the current branch (UAT, 3 Dec): parts needed, open orders, goods to receive, low stock.
 * Parts needed counts only approved parts the store can hand out now: a technician's request still waiting for the
 * customer, or one left on a job whose car has gone, is not the store's work (third UAT report).
 */
export async function procurementCounts(ctx: Ctx) {
  const b = ctx.currentBranchId;
  if (!b) return { parts: 0, orders: 0, receive: 0, low: 0 };
  return withTx(ctx, async (c) => {
    const r = (await c.query(
      `SELECT (SELECT count(*) FROM job_line l JOIN job_card j ON j.id = l.job_card_id JOIN item i ON i.id = l.item_id
                WHERE l.branch_id = $1 AND NOT l.removed AND l.approval_status = 'approved' AND l.issued_qty < l.qty AND i.item_type <> 'service'
                  AND j.status IN ('approved','awaiting_parts','in_progress','quality_check')) parts,
              (SELECT count(*) FROM purchase_order WHERE branch_id = $1 AND status IN ('draft','pending_approval','approved','partly_received')) orders,
              (SELECT count(*) FROM purchase_order WHERE branch_id = $1 AND status IN ('approved','partly_received')) receive,
              (SELECT count(*) FROM item_branch ib LEFT JOIN stock_balance sb ON sb.item_id = ib.item_id AND sb.branch_id = ib.branch_id
                WHERE ib.branch_id = $1 AND ib.reorder_level > 0 AND coalesce(sb.on_hand - sb.committed - sb.reserved, 0) <= ib.reorder_level) low`, [b])).rows[0];
    return { parts: Number(r.parts), orders: Number(r.orders), receive: Number(r.receive), low: Number(r.low) };
  });
}
