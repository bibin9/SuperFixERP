import type { PoolClient } from "pg";
import { Ctx, assertCan, canSee } from "../access";
import { withTx } from "../db";
import { forbidden, invalid, notFound, conflict } from "../errors";
import { audit } from "./audit";
import { getSetting } from "./settings";

/** M10 approval engine. One engine for every document type in WF-01. */

export type SubmitInput = {
  docType: string;
  docId: string;
  docRef: string;
  branchId: string;
  approverBranchId?: string; // e.g. the supplying branch for transfers
  amount?: string | null;
  discountPct?: string | null;
  summary?: Record<string, unknown>;
  /** The employee an HR request is about; line-manager steps go to that employee's manager (HR-14). */
  subjectEmployeeId?: string | null;
  /** WF-03 rule facts: the document's supplier, customer and the item categories on its lines. */
  supplierId?: string | null;
  customerId?: string | null;
  itemCategories?: string[] | null;
};

/** The distinct item categories of these items, for WF-03 category rules. */
export async function categoriesOf(c: PoolClient, itemIds: (string | null | undefined)[]) {
  const ids = itemIds.filter(Boolean);
  if (!ids.length) return [];
  return (await c.query("SELECT DISTINCT category FROM item WHERE id = ANY($1::uuid[]) AND category IS NOT NULL", [ids])).rows.map((r) => r.category as string);
}

export type Handler = {
  onApproved: (c: PoolClient, ctx: Ctx, req: ApprovalRequestRow) => Promise<void>;
  onRejected: (c: PoolClient, ctx: Ctx, req: ApprovalRequestRow, comment: string) => Promise<void>;
  onSentBack?: (c: PoolClient, ctx: Ctx, req: ApprovalRequestRow, comment: string) => Promise<void>;
};
export type ApprovalRequestRow = { id: string; doc_type: string; doc_id: string; doc_ref: string; branch_id: string; requested_by: string; amount: string | null };

const handlers = new Map<string, Handler>();
export const registerHandler = (docType: string, h: Handler) => handlers.set(docType, h);

type StepRow = { id: string; seq: number; name: string; approver_role_id: string | null; approver_user_id: string | null; approver_role_scope: string; backup_user_id: string | null;
  reminder_hours?: number | null; escalate_hours?: number | null; escalate_role_id?: string | null };

/**
 * Steps that apply to a document. Conditions are combined with AND (WF-03). Amount bands are
 * inclusive; the discount condition means "discount % above the value".
 */
async function matchingSteps(c: PoolClient, input: SubmitInput, afterSeq = -1): Promise<StepRow[]> {
  const r = await c.query(
    `SELECT s.* FROM workflow w JOIN workflow_step s ON s.workflow_id = w.id
      WHERE w.doc_type = $1 AND w.enabled AND s.enabled AND s.seq > $2
        AND (s.cond_branch_id IS NULL OR s.cond_branch_id = $3)
        AND (s.cond_min_amount IS NULL OR ($4::numeric IS NOT NULL AND $4::numeric >= s.cond_min_amount))
        AND (s.cond_max_amount IS NULL OR ($4::numeric IS NOT NULL AND $4::numeric <= s.cond_max_amount))
        AND (s.cond_min_discount_pct IS NULL OR ($5::numeric IS NOT NULL AND $5::numeric > s.cond_min_discount_pct))
        AND (s.cond_supplier_id IS NULL OR s.cond_supplier_id = $6::uuid)
        AND (s.cond_customer_id IS NULL OR s.cond_customer_id = $7::uuid)
        AND (s.cond_item_category IS NULL OR s.cond_item_category = ANY($8::text[]))
      ORDER BY s.seq`,
    [input.docType, afterSeq, input.branchId, input.amount ?? null, input.discountPct ?? null, input.supplierId ?? null, input.customerId ?? null, input.itemCategories ?? []],
  );
  const head = afterSeq < 0 ? await headOfficeStep(c, input) : null;
  return head ? [head, ...r.rows.filter((s) => s.seq > 0)] : r.rows;
}

/**
 * UAT, 2 Dec: a purchase order above the head-office limit (setting purchasing.head_office_limit, AED incl. VAT)
 * goes to head office (Procurement) first; the branch's own rules follow. At or below it the branch orders itself.
 * The step is not stored in the workflow, so changing the setting is all it takes; it runs as step 0.
 */
async function headOfficeStep(c: PoolClient, input: SubmitInput): Promise<StepRow | null> {
  if (input.docType !== "purchase_order" || input.amount == null) return null;
  const limit = Number(await getSetting(c, "purchasing.head_office_limit", input.branchId, 2500));
  if (!Number.isFinite(limit) || limit <= 0 || !(Number(input.amount) > limit)) return null;
  const role = (await c.query("SELECT id FROM role WHERE code = 'procurement' AND active")).rows[0]?.id
    ?? (await c.query("SELECT id FROM role WHERE is_admin AND active ORDER BY created_at LIMIT 1")).rows[0]?.id;
  if (!role) return null;
  return { id: null as unknown as string, seq: 0, name: `Head office (Procurement): above the AED ${limit.toLocaleString("en-US")} branch limit`,
    approver_role_id: role, approver_user_id: null, approver_role_scope: "any_branch", backup_user_id: null };
}

/** The head-office purchase limit (AED incl. VAT), for screens that explain who approves an order. */
export async function headOfficeLimit(c: PoolClient, branchId: string | null) {
  const n = Number(await getSetting(c, "purchasing.head_office_limit", branchId, 2500));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** True when the user can open the Approvals inbox (an admin role, or a role with Approvals view). */
async function canOpenApprovals(c: PoolClient, userId: string) {
  return !!(await c.query(
    `SELECT 1 FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id JOIN app_user u ON u.id = ubr.user_id
      WHERE ubr.user_id = $1 AND r.active AND u.status = 'active'
        AND (r.is_admin OR EXISTS (SELECT 1 FROM permission p WHERE p.role_id = r.id AND p.screen = 'approvals' AND p.action = 'view'))
      LIMIT 1`, [userId])).rowCount;
}

/** Creates the approver's task for a step. False when nobody but the requester could approve it (see below). */
async function createTask(c: PoolClient, reqId: string, input: SubmitInput, step: StepRow, requestedBy: string, laterStep = false): Promise<boolean | "line_manager_cannot_approve"> {
  const approverBranch = step.approver_role_scope === "supplying_branch" ? input.approverBranchId ?? input.branchId : input.branchId;
  let userId = step.approver_user_id;
  if (step.approver_role_scope === "line_manager") {
    const lm = input.subjectEmployeeId
      ? (await c.query("SELECT employee_line_manager_of($1) u", [input.subjectEmployeeId])).rows[0]?.u
      : (await c.query("SELECT employee_line_manager_user($1) u", [requestedBy])).rows[0]?.u;
    // UAT, 7 Dec: under the four roles a line manager can be a technician, who has no Approvals screen; the item then
    // sat unseen until it escalated to the Admin two days later. A line manager who cannot open Approvals is passed
    // over: the next step (the Admin) takes it at once, or, when this is the only step, the step's own role does.
    if (lm && !(await canOpenApprovals(c, lm))) {
      if (laterStep) return "line_manager_cannot_approve";
    } else if (lm) userId = lm;
  }
  // Rule 4: a user never approves their own document; if they are the only approver it goes to the backup.
  if (userId === requestedBy) userId = step.backup_user_id;
  let roleId = step.approver_role_id;
  let roleBranch = approverBranch;
  if (!userId && roleId) {
    const holders = (role: string, branch: string) => c.query(
      `SELECT DISTINCT u.id FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id JOIN role r ON r.id = ubr.role_id
        WHERE ubr.role_id = $1 AND r.active AND (ubr.branch_id = $2 OR ubr.branch_id IS NULL) AND u.status = 'active' AND u.id <> $3`,
      [role, branch, requestedBy],
    );
    if (!(await holders(roleId, roleBranch)).rowCount) {
      if (step.backup_user_id && step.backup_user_id !== requestedBy) userId = step.backup_user_id;
      else {
        // Four-role set-up: when nobody else holds the approver role here (no branch manager, or the only
        // procurement user raised it), the item goes to the Admin. When the Admin raised it and there is no
        // other Admin, nobody else can approve it, so this step passes on the spot and that is logged.
        const admins = (await c.query("SELECT id FROM role WHERE is_admin AND active ORDER BY created_at")).rows.map((r) => r.id as string);
        let found = false;
        for (const a of admins) if ((await holders(a, roleBranch)).rowCount) { roleId = a; found = true; break; }
        if (!found) return false;
      }
    }
  }
  // WF-07: when the approvers are reminded and when the item is also offered to the escalation role.
  const hours = async (own: number | null | undefined, key: string, dflt: number) => { const h = own ?? Number(await getSetting(c, key, input.branchId, dflt)); return Number.isFinite(h) && h > 0 ? h : null; };
  const remindH = await hours(step.reminder_hours, "approvals.reminder_hours", 24);
  const escalateH = await hours(step.escalate_hours, "approvals.escalate_hours", 48);
  const escRole = step.escalate_role_id ?? (await c.query("SELECT id FROM role WHERE code = $1 AND active", [String(await getSetting(c, "approvals.escalate_role", input.branchId, "admin"))])).rows[0]?.id
    ?? (await c.query("SELECT id FROM role WHERE is_admin AND active ORDER BY created_at LIMIT 1")).rows[0]?.id ?? null;
  await c.query(
    `INSERT INTO approval_task (request_id, branch_id, step_id, seq, step_name, approver_role_id, approver_branch_id, approver_user_id, backup_user_id, remind_after, escalate_after, escalate_role_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(hours => $10::int), now() + make_interval(hours => $11::int), $12)`,
    [reqId, input.branchId, step.id, step.seq, step.name, userId ? null : roleId, roleBranch, userId, step.backup_user_id, remindH, escalateH, escalateH && escRole ? escRole : null],
  );
  return true;
}

/**
 * Starts the first step from `steps` that has someone to approve it. Steps nobody else can approve are
 * passed and logged. Returns the step started, or null when every step was passed.
 */
async function startNextStep(c: PoolClient, reqId: string, input: SubmitInput, steps: StepRow[], requestedBy: string) {
  for (const [k, s] of steps.entries()) {
    await c.query("UPDATE approval_request SET current_seq = $2 WHERE id = $1", [reqId, s.seq]);
    const made = await createTask(c, reqId, input, s, requestedBy, k < steps.length - 1);
    if (made === "line_manager_cannot_approve") {
      await c.query("INSERT INTO approval_action (request_id, branch_id, user_id, action, comment) VALUES ($1,$2,$3,'auto_approved',$4)",
        [reqId, input.branchId, requestedBy, `${s.name}: passed on to the next approver, the line manager has no Approvals screen`]);
      continue;
    }
    if (made) return s;
    await c.query("INSERT INTO approval_action (request_id, branch_id, user_id, action, comment) VALUES ($1,$2,$3,'auto_approved',$4)",
      [reqId, input.branchId, requestedBy, `${s.name}: passed automatically, nobody other than the person who raised it can approve this step`]);
  }
  return null;
}

/**
 * Submits a document. If the workflow is off or no step matches, the document is approved at once
 * and that is logged (rule 1). Must run inside the caller's transaction.
 */
export async function submitForApproval(c: PoolClient, ctx: Ctx, input: SubmitInput): Promise<{ status: "approved" | "pending"; requestId: string }> {
  const steps = await matchingSteps(c, input);
  const status = steps.length ? "pending" : "approved";
  const r = await c.query(
    `INSERT INTO approval_request (branch_id, approver_branch_id, doc_type, doc_id, doc_ref, amount, discount_pct, summary, requested_by, status, current_seq, decided_at, subject_employee_id, supplier_id, customer_id, item_categories)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, CASE WHEN $10 = 'approved' THEN now() END, $12, $13, $14, $15) RETURNING id`,
    [input.branchId, input.approverBranchId ?? input.branchId, input.docType, input.docId, input.docRef, input.amount ?? null, input.discountPct ?? null,
      JSON.stringify(input.summary ?? {}), ctx.userId, status, steps[0]?.seq ?? null, input.subjectEmployeeId ?? null, input.supplierId ?? null, input.customerId ?? null, input.itemCategories ?? null],
  ).catch((e) => {
    if (e.code === "23505") throw conflict("This document is already waiting for approval.");
    throw e;
  });
  const reqId = r.rows[0].id;
  await c.query("INSERT INTO approval_action (request_id, branch_id, user_id, action) VALUES ($1,$2,$3,$4)", [reqId, input.branchId, ctx.userId, steps.length ? "submitted" : "auto_approved"]);
  if (steps.length && !(await startNextStep(c, reqId, input, steps, ctx.userId))) {
    await c.query("UPDATE approval_request SET status = 'approved', decided_at = now(), version = version + 1 WHERE id = $1", [reqId]);
    return { status: "approved" as const, requestId: reqId };
  }
  return { status, requestId: reqId };
}

const ELIGIBLE_SQL = `
  (t.approver_user_id = $1 OR t.backup_user_id = $1 OR EXISTS (
     SELECT 1 FROM user_branch_role ubr
      WHERE ubr.user_id = $1 AND ubr.role_id = t.approver_role_id
        AND (ubr.branch_id = t.approver_branch_id OR ubr.branch_id IS NULL))
   OR (${"t.escalate_after <= now()"} AND EXISTS (
     SELECT 1 FROM user_branch_role ubr
      WHERE ubr.user_id = $1 AND ubr.role_id = t.escalate_role_id
        AND (ubr.branch_id = t.approver_branch_id OR ubr.branch_id IS NULL))))
  AND r.requested_by <> $1`;
/** WF-07: this user is an approver only because the item waited too long and was escalated to them. */
const ESCALATED_ONLY_SQL = `NOT (coalesce(t.approver_user_id = $1, false) OR coalesce(t.backup_user_id = $1, false) OR EXISTS (
     SELECT 1 FROM user_branch_role ubr WHERE ubr.user_id = $1 AND ubr.role_id = t.approver_role_id AND (ubr.branch_id = t.approver_branch_id OR ubr.branch_id IS NULL)))`;
export { ELIGIBLE_SQL };

/** Approvals inbox: items waiting for me. Amounts follow field permissions (WF-05). */
export async function inbox(ctx: Ctx) {
  assertCan(ctx, "approvals", "view");
  return withTx(ctx, async (c) => {
    const r = await c.query(
      `SELECT t.id task_id, t.step_name, t.created_at, (t.remind_after <= now()) overdue, (${ESCALATED_ONLY_SQL}) escalated, r.id request_id, r.doc_type, r.doc_id, r.doc_ref, r.amount, r.discount_pct, r.summary,
              b.code branch_code, u.full_name requested_by_name
         FROM approval_task t JOIN approval_request r ON r.id = t.request_id
         JOIN branch b ON b.id = r.branch_id JOIN app_user u ON u.id = r.requested_by
        WHERE t.status = 'pending' AND r.status = 'pending' AND t.seq = r.current_seq AND ${ELIGIBLE_SQL}
          -- UAT, 4 Dec: a transfer is approved by someone who works at the supplying branch (approving sets the parts aside there).
          AND (r.doc_type <> 'stock_transfer' OR $2 OR r.approver_branch_id = ANY($3::uuid[]))
        ORDER BY t.created_at`,
      [ctx.userId, ctx.allBranches, ctx.branchIds],
    );
    // HR requests carry no prices; salary documents follow the salary field; the rest follow selling prices.
    const field = (t: string) => (["leave_request", "overtime_request", "hr_letter", "loan"].includes(t) ? null : ["salary_revision", "payroll_run", "final_settlement"].includes(t) ? "salary" : "selling_price");
    return r.rows.map((row) => { const f = field(row.doc_type); return !f || canSee(ctx, f, null) ? row : { ...row, amount: null, summary: {} }; });
  });
}

export async function sentByMe(ctx: Ctx) {
  return withTx(ctx, async (c) =>
    (await c.query(
      `SELECT r.*, b.code branch_code FROM approval_request r JOIN branch b ON b.id = r.branch_id
        WHERE r.requested_by = $1 ORDER BY r.created_at DESC LIMIT 50`,
      [ctx.userId],
    )).rows,
  );
}

export async function history(c: PoolClient, docType: string, docId: string) {
  return (await c.query(
    `SELECT a.*, u.full_name, t.step_name FROM approval_action a JOIN approval_request r ON r.id = a.request_id
       LEFT JOIN app_user u ON u.id = a.user_id LEFT JOIN approval_task t ON t.id = a.task_id
      WHERE r.doc_type = $1 AND r.doc_id = $2 ORDER BY a.at, a.id`,
    [docType, docId],
  )).rows;
}

/** Approve, reject (reason required) or send back (note required). Rechecked under lock. */
export async function act(ctx: Ctx, taskId: string, action: "approved" | "rejected" | "sent_back", comment = "", channel = "web") {
  if (action !== "approved" && !comment.trim()) throw invalid(action === "rejected" ? "A reason is required to reject." : "A note is required to send back.");
  await import("./workflow-handlers");
  return withTx(ctx, async (c) => {
    const t = await c.query("SELECT t.*, r.requested_by FROM approval_task t JOIN approval_request r ON r.id = t.request_id WHERE t.id = $1", [taskId]);
    if (!t.rowCount) throw notFound("Approval item");
    const task = t.rows[0];
    const rq = await c.query("SELECT * FROM approval_request WHERE id = $1 FOR UPDATE", [task.request_id]);
    const req = rq.rows[0];
    const locked = await c.query("SELECT * FROM approval_task WHERE id = $1 FOR UPDATE", [taskId]);
    if (req.status !== "pending" || locked.rows[0].status !== "pending" || task.seq !== req.current_seq) throw conflict("This approval has already been dealt with.");
    if (req.requested_by === ctx.userId) throw forbidden("You cannot approve your own document.");
    const elig = await c.query(`SELECT 1 FROM approval_task t JOIN approval_request r ON r.id = t.request_id WHERE t.id = $2 AND ${ELIGIBLE_SQL}`, [ctx.userId, taskId]);
    if (!elig.rowCount) throw forbidden("You are not an approver for this step.");

    await c.query("UPDATE approval_task SET status = $2, acted_at = now() WHERE id = $1", [taskId, action]);
    await c.query("INSERT INTO approval_action (request_id, branch_id, task_id, user_id, action, comment, channel) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [req.id, req.branch_id, taskId, ctx.userId, action, comment || null, channel]);
    const h = handlers.get(req.doc_type);
    if (action === "approved") {
      const next = await matchingSteps(c, { docType: req.doc_type, docId: req.doc_id, docRef: req.doc_ref, branchId: req.branch_id, approverBranchId: req.approver_branch_id, amount: req.amount, discountPct: req.discount_pct, supplierId: req.supplier_id, customerId: req.customer_id, itemCategories: req.item_categories }, task.seq);
      if (next.length) {
        await c.query("UPDATE approval_request SET version = version + 1 WHERE id = $1", [req.id]);
        const started = await startNextStep(c, req.id, { docType: req.doc_type, docId: req.doc_id, docRef: req.doc_ref, branchId: req.branch_id, approverBranchId: req.approver_branch_id, subjectEmployeeId: req.subject_employee_id }, next, req.requested_by);
        if (started) return { status: "pending" as const };
      }
      await c.query("UPDATE approval_request SET status = 'approved', decided_at = now(), version = version + 1 WHERE id = $1", [req.id]);
      if (h) await h.onApproved(c, ctx, req);
    } else if (action === "rejected") {
      await c.query("UPDATE approval_request SET status = 'rejected', decided_at = now(), version = version + 1 WHERE id = $1", [req.id]);
      if (h) await h.onRejected(c, ctx, req, comment);
    } else {
      await c.query("UPDATE approval_request SET status = 'sent_back', decided_at = now(), version = version + 1 WHERE id = $1", [req.id]);
      if (h?.onSentBack) await h.onSentBack(c, ctx, req, comment);
      else if (h) await h.onRejected(c, ctx, req, comment);
    }
    await audit(c, ctx, "approval_request", req.id, action, { doc_type: req.doc_type, doc_ref: req.doc_ref, comment }, req.branch_id);
    return { status: action };
  });
}

// =====================================================================================
// Client, 4 Dec (Section A #10): the transfer order page shows who it waits for and lets the approver (and the
// Admin) approve or reject it there, so Approve and Dispatch are found on the order itself.
// =====================================================================================

/** Admin may approve a transfer order they raised themselves (client, 4 Dec). Other documents keep rule 4. */
export const ADMIN_APPROVES_OWN_TRANSFER = true;
const isAdmin = (ctx: Ctx) => ctx.grants.some((g) => g.isAdmin);

/** The pending approval of a document, who it waits for, and what this user can do about it. */
export async function pendingApproval(ctx: Ctx, docType: string, docId: string) {
  return withTx(ctx, async (c) => {
    const t = (await c.query(
      `SELECT t.id task_id, t.step_name, t.approver_user_id, t.approver_role_id, t.approver_branch_id, r.requested_by, r.approver_branch_id req_branch,
              ro.name role_name, au.full_name user_name, ($1::uuid IS NOT NULL AND ${ELIGIBLE_SQL.replace(/\$1/g, "$1::uuid")}) eligible
         FROM approval_request r JOIN approval_task t ON t.request_id = r.id AND t.seq = r.current_seq AND t.status = 'pending'
         LEFT JOIN role ro ON ro.id = t.approver_role_id LEFT JOIN app_user au ON au.id = t.approver_user_id
        WHERE r.doc_type = $2 AND r.doc_id = $3 AND r.status = 'pending' ORDER BY t.created_at DESC LIMIT 1`, [ctx.userId, docType, docId])).rows[0];
    if (!t) return null;
    const names = t.approver_role_id ? (await c.query(
      `SELECT DISTINCT u.full_name FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id
        WHERE ubr.role_id = $1 AND (ubr.branch_id = $2 OR ubr.branch_id IS NULL) AND u.status = 'active' AND u.id <> $3 ORDER BY 1 LIMIT 5`,
      [t.approver_role_id, t.approver_branch_id, t.requested_by])).rows.map((r) => r.full_name as string) : [];
    const own = t.requested_by === ctx.userId;
    const supplyOk = docType !== "stock_transfer" || ctx.allBranches || ctx.branchIds.includes(t.req_branch);
    const canAct = !!t.eligible && !own && supplyOk;
    const asAdmin = !canAct && isAdmin(ctx) && docType === "stock_transfer" && (!own || ADMIN_APPROVES_OWN_TRANSFER);
    return { taskId: t.task_id as string, step: t.step_name as string, waitingFor: t.user_name ?? t.role_name ?? "the approver", names, own, canAct, asAdmin };
  });
}

/**
 * The Admin approves or rejects a waiting transfer order from the order itself (client, 4 Dec), also one they raised.
 * The remaining approval steps are settled by this decision, and it is logged as the Admin's.
 */
export async function adminDecideTransfer(ctx: Ctx, transferId: string, action: "approved" | "rejected", comment = "") {
  if (!isAdmin(ctx)) throw forbidden("Only the Admin can do this here. Approvers use the Approvals screen.");
  if (action === "rejected" && !comment.trim()) throw invalid("A reason is required to reject.");
  await import("./workflow-handlers");
  return withTx(ctx, async (c) => {
    const req = (await c.query("SELECT * FROM approval_request WHERE doc_type = 'stock_transfer' AND doc_id = $1 AND status = 'pending' FOR UPDATE", [transferId])).rows[0];
    if (!req) throw conflict("This transfer order is not waiting for approval.");
    if (req.requested_by === ctx.userId && !ADMIN_APPROVES_OWN_TRANSFER) throw forbidden("You cannot approve your own document.");
    const task = (await c.query("SELECT * FROM approval_task WHERE request_id = $1 AND seq = $2 AND status = 'pending' FOR UPDATE", [req.id, req.current_seq])).rows[0];
    if (task) await c.query("UPDATE approval_task SET status = $2, acted_at = now() WHERE id = $1", [task.id, action]);
    const note = `${action === "approved" ? "Approved" : "Rejected"} by the Admin on the transfer order${req.requested_by === ctx.userId ? " (raised by the Admin)" : ""}${comment.trim() ? `: ${comment.trim()}` : ""}`;
    await c.query("INSERT INTO approval_action (request_id, branch_id, task_id, user_id, action, comment, channel) VALUES ($1,$2,$3,$4,$5,$6,'web')",
      [req.id, req.branch_id, task?.id ?? null, ctx.userId, action, note]);
    await c.query("UPDATE approval_request SET status = $2, decided_at = now(), version = version + 1 WHERE id = $1", [req.id, action]);
    const h = handlers.get("stock_transfer");
    if (h) { if (action === "approved") await h.onApproved(c, ctx, req); else await h.onRejected(c, ctx, req, comment.trim() || note); }
    await audit(c, ctx, "approval_request", req.id, action, { doc_type: req.doc_type, doc_ref: req.doc_ref, comment: note, by_admin: true }, req.branch_id);
  });
}
