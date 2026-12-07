import type { PoolClient } from "pg";
import { Ctx, assertCan, can } from "../access";
import { withTx, withAnonTx, withBranchSystemTx } from "../db";
import { conflict, forbidden, invalid, notFound } from "../errors";
import { audit } from "./audit";
import { getSetting } from "./settings";
import { D, parseDec } from "../money";
import { optStr, required, str, int, MAX_ODOMETER_KM } from "../validate";
import { setStatus, STATUS_LABEL, pendingExtraWork, unfinishedWork } from "./jobs";
import { releaseStatus, maybeCloseJob } from "./billing";
import { isTechnicianAt } from "./technicians";
export { workedHoursSql } from "./worked-sql";

/** M05 workshop floor: assignment, clocking, part requests, quality check, delivery and the board. */

export type TimeEvent = { kind: string; at: Date | string; reason?: string | null };
const ACTIVE_JOB = ["approved", "awaiting_parts", "in_progress", "quality_check"];

/** FSD 5.4: clocked time = sum of working segments (clock in or resume, to pause or clock out). */
export function clockedMinutes(events: TimeEvent[], now = new Date()) {
  let total = 0, start: number | null = null;
  const pauses: Record<string, number> = {};
  let pauseStart: number | null = null, pauseReason = "";
  for (const e of [...events].sort((a, b) => +new Date(a.at) - +new Date(b.at))) {
    const t = +new Date(e.at);
    if (e.kind === "clock_in" || e.kind === "resume") {
      if (pauseStart !== null) { pauses[pauseReason] = (pauses[pauseReason] ?? 0) + (t - pauseStart) / 60000; pauseStart = null; }
      if (start === null) start = t;
    } else if (e.kind === "pause" || e.kind === "clock_out") {
      if (start !== null) { total += (t - start) / 60000; start = null; }
      if (e.kind === "pause") { pauseStart = t; pauseReason = e.reason ?? "other"; }
      else pauseStart = null;
    }
  }
  if (start !== null) total += (+now - start) / 60000;
  return { minutes: Math.max(0, Math.round(total)), pauses };
}

/**
 * One technician's time over several lines (UAT, 3 Dec: "show overall job time"). A tap on My jobs clocks every line
 * of the job card at once, so the working spans of the lines overlap: they are merged, so the time is counted once.
 * Pauses are merged the same way, per reason.
 */
export function techMinutes(events: (TimeEvent & { job_line_id: string })[], now = new Date()) {
  const work: [number, number][] = [];
  const pause: Record<string, [number, number][]> = {};
  const byLine = new Map<string, (TimeEvent & { job_line_id: string })[]>();
  for (const e of events) byLine.set(e.job_line_id, [...(byLine.get(e.job_line_id) ?? []), e]);
  for (const list of byLine.values()) {
    let w: number | null = null, p: number | null = null, reason = "";
    for (const e of [...list].sort((a, b) => +new Date(a.at) - +new Date(b.at))) {
      const t = +new Date(e.at);
      if (p !== null && e.kind !== "pause") { (pause[reason] ??= []).push([p, t]); p = null; }
      if (e.kind === "clock_in" || e.kind === "resume") { if (w === null) w = t; }
      else if (e.kind === "pause" || e.kind === "clock_out") {
        if (w !== null) { work.push([w, t]); w = null; }
        if (e.kind === "pause" && p === null) { p = t; reason = e.reason ?? "other"; }
      }
    }
    if (w !== null) work.push([w, +now]);
  }
  const pauses: Record<string, number> = {};
  for (const [r, iv] of Object.entries(pause)) pauses[r] = mergedMs(iv) / 60000;
  return { minutes: Math.max(0, Math.round(mergedMs(work) / 60000)), pauses };
}

/**
 * One technician's time split across the lines worked at the same time (UAT, 3 Dec: "average time for each work").
 * While several lines are clocked together, each minute is shared by them in proportion to their standard hours
 * (evenly when none has a standard); time on a single line counts in full. The parts add up to techMinutes.
 */
export function splitLineMinutes(events: (TimeEvent & { job_line_id: string })[], stdHours: Record<string, number | string | null | undefined>, now = new Date()) {
  const out: Record<string, number> = {};
  const working = new Set<string>();
  let last: number | null = null;
  const share = (to: number) => {
    if (last === null || !working.size || to <= last) return;
    const ids = [...working], w = ids.map((id) => Math.max(0, Number(stdHours[id] ?? 0)));
    const sum = w.reduce((a, b) => a + b, 0);
    ids.forEach((id, k) => { out[id] = (out[id] ?? 0) + ((to - last!) / 60000) * (sum > 0 ? w[k] / sum : 1 / ids.length); });
  };
  for (const e of [...events].sort((a, b) => +new Date(a.at) - +new Date(b.at))) {
    const t = +new Date(e.at);
    share(t); last = t;
    if (e.kind === "clock_in" || e.kind === "resume") working.add(e.job_line_id); else working.delete(e.job_line_id);
  }
  share(+now);
  for (const id of Object.keys(out)) out[id] = Math.round(out[id] * 10) / 10;
  return out;
}

/** Total length of a set of time spans, counting overlaps once. */
export function mergedMs(spans: [number, number][]) {
  let total = 0, cs = -Infinity, ce = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a > ce) { if (ce > cs) total += ce - cs; cs = a; ce = b; } else if (b > ce) ce = b;
  }
  if (ce > cs) total += ce - cs;
  return total;
}


/** State of one technician on one line, from that technician's last event on it. */
const lineState = (last?: { kind: string } | null) =>
  !last ? "not_started" : last.kind === "clock_out" ? "done" : last.kind === "pause" ? "paused" : "working";

/** WS-05 colours: green below the amber threshold, amber up to 100% of standard, red above. */
export function lineColour(minutes: number, standardHours: number | string | null, amberPct: number) {
  const std = Number(standardHours ?? 0) * 60;
  if (!std) return "";
  const pct = (minutes / std) * 100;
  return pct > 100 ? "red" : pct >= amberPct ? "amber" : "green";
}

/** WS-05 job colour on the board: red once the promised time has passed, amber inside the warning window. */
export function jobColour(promisedAt: Date | string | null, warnMinutes: number, now = new Date()) {
  if (!promisedAt) return "";
  const left = (+new Date(promisedAt) - +now) / 60000;
  return left < 0 ? "red" : left < warnMinutes ? "amber" : "green";
}


// ---------- assignment (WS-02) ----------

/** Several technicians can share a line; the first is the line's main technician. */
export async function setAssignments(ctx: Ctx, lineId: string, techIds: string[], bayId?: string | null) {
  return withTx(ctx, (c) => setAssignmentsIn(c, ctx, lineId, techIds, bayId));
}

/**
 * UAT, 3 Dec: assign the same technicians to several work lines, or the whole job, in one go. All or nothing:
 * the same rules as one line (parts issued first, technicians of this branch only).
 */
export async function assignLines(ctx: Ctx, jobId: string, lineIds: string[], techIds: string[], bayId?: string | null) {
  const ids = [...new Set(lineIds.filter(Boolean))];
  if (!ids.length) throw invalid("Tick the work lines to assign.");
  if (!techIds.filter(Boolean).length) throw invalid("Tick at least one technician.");
  return withTx(ctx, async (c) => {
    const ok = (await c.query("SELECT id FROM job_line WHERE job_card_id = $1 AND id = ANY($2::uuid[])", [jobId, ids])).rowCount;
    if (ok !== ids.length) throw invalid("A ticked line is not on this job card.");
    for (const id of ids) await setAssignmentsIn(c, ctx, id, techIds, bayId);
    return ids.length;
  });
}

async function setAssignmentsIn(c: PoolClient, ctx: Ctx, lineId: string, techIds: string[], bayId?: string | null) {
  {
    const l = (await c.query("SELECT l.*, j.status job_status FROM job_line l JOIN job_card j ON j.id = l.job_card_id WHERE l.id = $1 FOR UPDATE OF l", [lineId])).rows[0];
    if (!l) throw notFound("Job line");
    if (!can(ctx, "workshop", "edit", l.branch_id) && !can(ctx, "jobs", "edit", l.branch_id)) throw forbidden();
    if (!ACTIVE_JOB.includes(l.job_status)) throw invalid("Work can be assigned only on an open job.");
    if (l.line_type !== "labour" && l.line_type !== "outside") throw invalid("Assign technicians to labour lines.");
    const ids = [...new Set(techIds.filter(Boolean))];
    // Parts first, technician second (UAT, 2 Dec): before the work starts, a technician is assigned only once every
    // approved part is issued to the job, so nobody is booked on a car whose parts are not here.
    if (ids.length && ["approved", "awaiting_parts"].includes(l.job_status)) {
      const missing = (await c.query(
        `SELECT pl.description FROM job_line pl JOIN item i ON i.id = pl.item_id
          WHERE pl.job_card_id = $1 AND NOT pl.removed AND pl.approval_status = 'approved' AND i.item_type <> 'service' AND pl.issued_qty < pl.qty`, [l.job_card_id])).rows;
      if (missing.length) throw invalid(`Issue the parts first: ${missing.map((m) => m.description).join(", ")}. Technicians are assigned once the parts are here.`);
    }
    for (const t of ids) if (!(await isTechnicianAt(c, t, l.branch_id))) throw invalid("Only technicians of this branch can be assigned.");
    const before = (await c.query("SELECT technician_id FROM job_assignment WHERE job_line_id = $1 ORDER BY assigned_at", [lineId])).rows.map((r) => r.technician_id);
    await c.query("DELETE FROM job_assignment WHERE job_line_id = $1 AND NOT (technician_id = ANY($2::uuid[]))", [lineId, ids]);
    for (const t of ids) {
      await c.query(`INSERT INTO job_assignment (branch_id, job_line_id, technician_id, bay_id, assigned_by) VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (job_line_id, technician_id) DO UPDATE SET bay_id = EXCLUDED.bay_id`, [l.branch_id, lineId, t, bayId || null, ctx.userId]);
    }
    await c.query("UPDATE job_line SET technician_id = $2, version = version + 1 WHERE id = $1", [lineId, ids[0] ?? null]);
    if (bayId) await c.query("UPDATE job_card SET bay_id = $2 WHERE id = $1", [l.job_card_id, bayId]);
    await audit(c, ctx, "job_line", lineId, "assign", { technicians: { old: before, new: ids } }, l.branch_id);
  }
}

/**
 * Mark work complete on the technician's behalf (UAT, 3 Dec: the technician's phone or tablet is not working):
 * a clock-out for each assigned technician not finished yet, on the given lines or the whole job, recorded as made
 * by this user. A running timer stops now.
 */
export async function markWorkComplete(ctx: Ctx, jobId: string, lineIds?: string[]) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT * FROM job_card WHERE id = $1 FOR UPDATE", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    if (!can(ctx, "workshop", "edit", j.branch_id) && !can(ctx, "jobs", "edit", j.branch_id)) throw forbidden();
    if (!["approved", "awaiting_parts", "in_progress"].includes(j.status)) throw invalid("Work can be marked complete only while the job is in the workshop.");
    const left = await unfinishedWork(c, jobId, lineIds?.length ? lineIds : undefined);
    if (!left.length) throw invalid("The work is already marked finished.");
    for (const r of left) await c.query(
      `INSERT INTO time_event (branch_id, job_card_id, job_line_id, technician_id, kind, reason, device, recorded_by) VALUES ($1,$2,$3,$4,'clock_out','marked_complete','branch',$5)`,
      [r.branch_id, jobId, r.line_id, r.tech, ctx.userId]);
    if (j.status !== "in_progress") await setStatus(c, ctx, j, "in_progress", "Work marked complete by the branch");
    await audit(c, ctx, "job_card", jobId, "work_marked_complete", { for: left.map((r) => `${r.full_name}: ${r.description}`) }, j.branch_id);
    return left.length;
  });
}

// ---------- technician home (WS-04, UX-02) ----------

/**
 * Who is working on each job right now, from every assigned technician's last clock event on each approved line
 * (UAT retest, 3 Dec: the board said "working" after the technician had finished). allDone: every assigned
 * technician has pressed Work finished, so the job can go to the quality check.
 */
export async function jobWorkState(c: PoolClient, jobIds: string[]) {
  const out: Record<string, { working: string[]; paused: string[]; waiting: string[]; done: string[]; allDone: boolean }> = {};
  if (!jobIds.length) return out;
  const rows = (await c.query(
    `WITH pairs AS (
       SELECT l.job_card_id, l.id line_id, t.tech FROM job_line l
         CROSS JOIN LATERAL (SELECT l.technician_id tech WHERE l.technician_id IS NOT NULL UNION SELECT a.technician_id FROM job_assignment a WHERE a.job_line_id = l.id) t
        WHERE l.job_card_id = ANY($1::uuid[]) AND NOT l.removed AND l.approval_status = 'approved')
     SELECT p.job_card_id, u.full_name,
            (SELECT e.kind FROM time_event e WHERE e.job_line_id = p.line_id AND e.technician_id = p.tech ORDER BY e.at DESC, e.created_at DESC LIMIT 1) last
       FROM pairs p JOIN app_user u ON u.id = p.tech`, [jobIds])).rows;
  for (const r of rows) {
    const o = (out[r.job_card_id] ??= { working: [], paused: [], waiting: [], done: [], allDone: false });
    const list = r.last === "clock_in" || r.last === "resume" ? o.working : r.last === "pause" ? o.paused : r.last === "clock_out" ? o.done : o.waiting;
    if (!list.includes(r.full_name)) list.push(r.full_name);
  }
  for (const id of Object.keys(out)) { const o = out[id]; o.allDone = o.done.length > 0 && !o.working.length && !o.paused.length && !o.waiting.length; }
  return out;
}

/** The technician's own part requests on open jobs, with where each stands (UAT retest, 3 Dec). */
export async function myPartRequests(ctx: Ctx) {
  return withTx(ctx, async (c) => (await c.query(
    `SELECT pr.id, pr.job_card_id, pr.qty, pr.requested_at, ${PR_STAGE_SQL} stage, coalesce(i.part_no || ' · ' || i.description, pr.description) part, j.doc_no
       FROM part_request pr JOIN job_card j ON j.id = pr.job_card_id LEFT JOIN item i ON i.id = pr.item_id
      WHERE pr.requested_by = $1 AND j.status = ANY($2::text[]) AND pr.status <> 'cancelled' ORDER BY pr.requested_at DESC LIMIT 20`, [ctx.userId, ACTIVE_JOB])).rows);
}

/** Board work state of one job (for tests and checks). */
export async function boardWorkState(ctx: Ctx, jobId: string) {
  return withTx(ctx, async (c) => (await jobWorkState(c, [jobId]))[jobId]);
}

export async function myJobs(ctx: Ctx) {
  return withTx(ctx, async (c) => {
    const rows = (await c.query(
      `SELECT l.id line_id, l.description, l.for_request, l.standard_hours, l.line_no, l.extra_work, j.id job_id, j.doc_no, j.status job_status, j.promised_at, j.branch_id,
              v.make, v.model, v.registered_in, v.plate_code, v.plate_number, b.code bay_code,
              j.complaints, e.service_asked enquiry_asked, e.deferred_concerns
         FROM job_line l JOIN job_card j ON j.id = l.job_card_id JOIN vehicle v ON v.id = j.vehicle_id LEFT JOIN bay b ON b.id = j.bay_id
         LEFT JOIN enquiry e ON e.id = j.enquiry_id
        WHERE NOT l.removed AND l.approval_status = 'approved' AND j.status = ANY($2::text[])
          AND (l.technician_id = $1 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $1))
        ORDER BY j.promised_at NULLS LAST, j.doc_no, l.line_no`, [ctx.userId, ACTIVE_JOB])).rows;
    const ev = rows.length ? (await c.query("SELECT * FROM time_event WHERE technician_id = $1 AND job_line_id = ANY($2::uuid[]) ORDER BY at, created_at", [ctx.userId, rows.map((r) => r.line_id)])).rows : [];
    const amber = Number(await getSetting(c, "workshop.amber_pct", ctx.currentBranchId, 85));
    const failed = rows.length ? (await c.query(
      `SELECT DISTINCT ON (job_card_id) job_card_id, result, items, note, checked_at FROM qc_check WHERE job_card_id = ANY($1::uuid[]) ORDER BY job_card_id, checked_at DESC`,
      [[...new Set(rows.map((r) => r.job_id))]])).rows.filter((q) => q.result === "fail") : [];
    const work = await jobWorkState(c, [...new Set(rows.map((r) => r.job_id as string))]);
    const jobMin: Record<string, number> = {};
    for (const id of new Set(rows.map((r) => r.job_id as string))) {
      const ids = new Set(rows.filter((r) => r.job_id === id).map((r) => r.line_id));
      jobMin[id] = techMinutes(ev.filter((e) => ids.has(e.job_line_id))).minutes;
    }
    const jobStd: Record<string, number> = {};
    for (const r of rows) jobStd[r.job_id] = (jobStd[r.job_id] ?? 0) + Number(r.standard_hours ?? 0);
    return rows.map((r) => {
      const mine = ev.filter((e) => e.job_line_id === r.line_id);
      const last = mine[mine.length - 1];
      const t = clockedMinutes(mine);
      const qc = failed.find((q) => q.job_card_id === r.job_id);
      return { ...r, work: work[r.job_id], state: lineState(last), job_minutes: jobMin[r.job_id], job_std: jobStd[r.job_id], job_colour: lineColour(jobMin[r.job_id], jobStd[r.job_id], amber), pauseReason: last?.kind === "pause" ? last.reason : null, minutes: t.minutes, colour: lineColour(t.minutes, r.standard_hours, amber),
        qcFailed: qc ? (qc.items as { label: string; result: string; note?: string }[]).filter((i) => i.result === "failed") : [],
        // Codex UAT, 3 Dec: the quality check failed after this work was finished, so it is rework to start again.
        rework: !!qc && lineState(last) === "done" && (!last || new Date(last.at) <= new Date(qc.checked_at)) };
    });
  });
}

/**
 * Clock in, pause, resume, clock out (WS-04). One job at a time: clocking into a line while working
 * on another pauses the other with "Switched job", after the technician confirms.
 */
export async function clock(ctx: Ctx, lineId: string, kind: "clock_in" | "pause" | "resume" | "clock_out", f: { reason?: string; confirmSwitch?: boolean; device?: string } = {}) {
  return withTx(ctx, async (c) => {
    const l = (await c.query("SELECT l.*, j.status job_status, j.doc_no, j.id job_id, j.checked_in_at FROM job_line l JOIN job_card j ON j.id = l.job_card_id WHERE l.id = $1", [lineId])).rows[0];
    if (!l) throw notFound("Job line");
    const assigned = l.technician_id === ctx.userId || (await c.query("SELECT 1 FROM job_assignment WHERE job_line_id = $1 AND technician_id = $2", [lineId, ctx.userId])).rowCount;
    if (!assigned) throw forbidden("This work is not assigned to you.");
    if (!["approved", "awaiting_parts", "in_progress"].includes(l.job_status)) throw invalid(`The job is ${STATUS_LABEL[l.job_status] ?? l.job_status}; clocking is closed.`);
    // Work starts only once the car is checked in (UAT, 2 Dec): a job card can now be made before the car arrives.
    if ((kind === "clock_in" || kind === "resume") && !l.checked_in_at) throw invalid(`The car for job ${l.doc_no} is not checked in yet. Ask the branch user to check it in on the job card first.`);
    // Serialise this technician's clocking so two taps cannot both start work.
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [ctx.userId]);
    const lastHere = (await c.query("SELECT * FROM time_event WHERE technician_id = $1 AND job_line_id = $2 ORDER BY at DESC, created_at DESC LIMIT 1", [ctx.userId, lineId])).rows[0];
    const state = lineState(lastHere);
    let reason: string | null = null;
    if (kind === "clock_in" || kind === "resume") {
      if (state === "working") throw conflict("You are already clocked in on this work.");
      const other = (await c.query(
        `SELECT DISTINCT ON (job_line_id) e.*, j.doc_no FROM time_event e JOIN job_card j ON j.id = e.job_card_id
          WHERE e.technician_id = $1 AND e.job_line_id <> $2 ORDER BY job_line_id, at DESC, created_at DESC`, [ctx.userId, lineId])).rows
        .filter((e) => e.kind === "clock_in" || e.kind === "resume");
      if (other.length && !f.confirmSwitch) throw conflict(`You are clocked in on job ${other[0].doc_no}. Switch to this job? It will be paused.`);
      for (const o of other) {
        await c.query("INSERT INTO time_event (branch_id, job_card_id, job_line_id, technician_id, kind, reason, device) VALUES ($1,$2,$3,$4,'pause','switched',$5)",
          [o.branch_id, o.job_card_id, o.job_line_id, ctx.userId, optStr(f.device)]);
      }
      kind = state === "paused" ? "resume" : "clock_in";
      if (["approved", "awaiting_parts"].includes(l.job_status)) await setStatus(c, ctx, { id: l.job_id, branch_id: l.branch_id, status: l.job_status }, "in_progress", "Technician clocked in");
    } else if (kind === "pause") {
      if (state !== "working") throw invalid("You are not clocked in on this work.");
      reason = required(f.reason, "Pause reason");
      const ok = await c.query("SELECT 1 FROM lookup_value WHERE list = 'pause_reason' AND code = $1 AND active", [reason]);
      if (!ok.rowCount) throw invalid("Choose a pause reason.");
    } else if (kind === "clock_out") {
      if (state !== "working" && state !== "paused") throw invalid("You have not started this work.");
    }
    await c.query("INSERT INTO time_event (branch_id, job_card_id, job_line_id, technician_id, kind, reason, device) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [l.branch_id, l.job_card_id, lineId, ctx.userId, kind, reason, optStr(f.device)]);
    return { kind };
  });
}

/**
 * One tap for the whole job card (UAT, 3 Dec: "clock in all the jobs under one job card"). Acts on every approved
 * line of the job assigned to this technician, in one go:
 *  - clock_in: starts or resumes each line not being worked on (new or paused). Other lines on this same job keep
 *    running; work on another job is paused as "switched" once the technician confirms. If every line is already
 *    finished, it clocks in on them again ("not finished after all").
 *  - pause: pauses every line being worked on, with the reason.
 *  - clock_out: Work finished on every started line. Lines never started stay open (new approved extra work).
 * Time is recorded on each line, so lines worked at the same time each show the full time.
 */
export async function clockJob(ctx: Ctx, jobId: string, kind: "clock_in" | "pause" | "clock_out", f: { reason?: string; confirmSwitch?: boolean; device?: string } = {}) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT id, branch_id, status, doc_no, checked_in_at FROM job_card WHERE id = $1", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    const lines = (await c.query(
      `SELECT l.id FROM job_line l WHERE l.job_card_id = $1 AND NOT l.removed AND l.approval_status = 'approved'
          AND (l.technician_id = $2 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $2))
        ORDER BY l.line_no`, [jobId, ctx.userId])).rows.map((r) => r.id as string);
    if (!lines.length) throw forbidden("No work on this job is assigned to you.");
    if (!["approved", "awaiting_parts", "in_progress"].includes(j.status)) throw invalid(`The job is ${STATUS_LABEL[j.status] ?? j.status}; clocking is closed.`);
    if (kind === "clock_in" && !j.checked_in_at) throw invalid(`The car for job ${j.doc_no} is not checked in yet. Ask the branch user to check it in on the job card first.`);
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [ctx.userId]);
    const last = (await c.query(
      `SELECT DISTINCT ON (job_line_id) job_line_id, kind FROM time_event WHERE technician_id = $1 AND job_line_id = ANY($2::uuid[])
        ORDER BY job_line_id, at DESC, created_at DESC`, [ctx.userId, lines])).rows;
    const state = (id: string) => lineState(last.find((e) => e.job_line_id === id));
    const ins = (lineId: string, k: string, reason: string | null) => c.query(
      "INSERT INTO time_event (branch_id, job_card_id, job_line_id, technician_id, kind, reason, device) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [j.branch_id, jobId, lineId, ctx.userId, k, reason, optStr(f.device)]);
    let n = 0;
    if (kind === "clock_in") {
      let todo = lines.filter((id) => state(id) === "not_started" || state(id) === "paused");
      if (!todo.length) todo = lines.filter((id) => state(id) === "done");
      if (!todo.length) throw conflict("You are already clocked in on all your work on this job.");
      const other = (await c.query(
        `SELECT DISTINCT ON (job_line_id) e.*, j.doc_no FROM time_event e JOIN job_card j ON j.id = e.job_card_id
          WHERE e.technician_id = $1 AND e.job_card_id <> $2 ORDER BY job_line_id, at DESC, created_at DESC`, [ctx.userId, jobId])).rows
        .filter((e) => e.kind === "clock_in" || e.kind === "resume");
      if (other.length && !f.confirmSwitch) throw conflict(`You are clocked in on job ${other[0].doc_no}. Switch to this job? It will be paused.`);
      for (const o of other) {
        await c.query("INSERT INTO time_event (branch_id, job_card_id, job_line_id, technician_id, kind, reason, device) VALUES ($1,$2,$3,$4,'pause','switched',$5)",
          [o.branch_id, o.job_card_id, o.job_line_id, ctx.userId, optStr(f.device)]);
      }
      for (const id of todo) { await ins(id, state(id) === "paused" ? "resume" : "clock_in", null); n++; }
      if (["approved", "awaiting_parts"].includes(j.status)) await setStatus(c, ctx, { id: jobId, branch_id: j.branch_id, status: j.status }, "in_progress", "Technician clocked in");
    } else if (kind === "pause") {
      const reason = required(f.reason, "Pause reason");
      const ok = await c.query("SELECT 1 FROM lookup_value WHERE list = 'pause_reason' AND code = $1 AND active", [reason]);
      if (!ok.rowCount) throw invalid("Choose a pause reason.");
      for (const id of lines.filter((x) => state(x) === "working")) { await ins(id, "pause", reason); n++; }
      if (!n) throw invalid("You are not clocked in on this job.");
    } else {
      for (const id of lines.filter((x) => state(x) === "working" || state(x) === "paused")) { await ins(id, "clock_out", null); n++; }
      if (!n) throw invalid("You have not started any work on this job.");
    }
    return { kind, lines: n };
  });
}

/** WS-07: a supervisor corrects a clock event; the original time is kept and the event is marked. */
export async function correctEvent(ctx: Ctx, eventId: string, newAt: string, reason: string) {
  const why = required(reason, "Reason");
  const at = new Date(str(newAt));
  if (isNaN(+at)) throw invalid("Enter the corrected time.");
  if (+at > Date.now() + 60_000) throw invalid("The corrected time cannot be in the future.");
  return withTx(ctx, async (c) => {
    const e = (await c.query("SELECT * FROM time_event WHERE id = $1 FOR UPDATE", [eventId])).rows[0];
    if (!e) throw notFound("Clock event");
    assertCan(ctx, "workshop", "edit", e.branch_id);
    if (e.technician_id === ctx.userId) throw forbidden("You cannot correct your own clock events.");
    await c.query("UPDATE time_event SET at = $2, original_at = coalesce(original_at, at), corrected = true, correction_reason = $3, corrected_by = $4 WHERE id = $1",
      [eventId, at.toISOString(), why, ctx.userId]);
    await audit(c, ctx, "time_event", eventId, "corrected", { at: { old: e.at, new: at.toISOString() }, reason: why }, e.branch_id);
  });
}

/** Clock events and clocked time per line for the job card (supervisor view). */
export async function jobTime(c: PoolClient, ctx: Ctx, jobId: string, branchId: string) {
  const ev = (await c.query(
    `SELECT e.*, u.full_name technician_name FROM time_event e JOIN app_user u ON u.id = e.technician_id WHERE e.job_card_id = $1 ORDER BY e.at, e.created_at`, [jobId])).rows;
  const assignments = (await c.query(
    `SELECT a.job_line_id, a.technician_id, u.full_name FROM job_assignment a JOIN app_user u ON u.id = a.technician_id WHERE a.branch_id = $1 AND a.job_line_id IN (SELECT id FROM job_line WHERE job_card_id = $2) ORDER BY a.assigned_at`,
    [branchId, jobId])).rows;
  const amber = Number(await getSetting(c, "workshop.amber_pct", branchId, 85));
  const byLine: Record<string, { minutes: number; techs: Record<string, { name: string; minutes: number; state: string }> }> = {};
  for (const e of ev) {
    byLine[e.job_line_id] ??= { minutes: 0, techs: {} };
    byLine[e.job_line_id].techs[e.technician_id] ??= { name: e.technician_name, minutes: 0, state: "" };
  }
  for (const [lineId, v] of Object.entries(byLine)) {
    for (const techId of Object.keys(v.techs)) {
      const mine = ev.filter((e) => e.job_line_id === lineId && e.technician_id === techId);
      const m = clockedMinutes(mine).minutes;
      v.techs[techId].minutes = m;
      v.techs[techId].state = lineState(mine[mine.length - 1]);
      v.minutes += m;
    }
  }
  // UAT, 3 Dec: time is shown per technician for the whole job, overlapping lines counted once.
  const byTech = [...new Set(ev.map((e) => e.technician_id as string))].map((tid) => {
    const mine = ev.filter((e) => e.technician_id === tid);
    return { id: tid, name: mine[0].technician_name as string, minutes: techMinutes(mine).minutes };
  });
  const totalMinutes = byTech.reduce((a, t) => a + t.minutes, 0);
  const stdHours = Math.round(Number((await c.query("SELECT coalesce(sum(standard_hours), 0) h FROM job_line WHERE job_card_id = $1 AND NOT removed AND approval_status = 'approved' AND line_type IN ('labour','outside')", [jobId])).rows[0].h) * 100) / 100;
  const qc = (await c.query("SELECT q.*, u.full_name FROM qc_check q LEFT JOIN app_user u ON u.id = q.checked_by WHERE job_card_id = $1 ORDER BY checked_at DESC", [jobId])).rows;
  const delivery = (await c.query("SELECT d.*, u.full_name FROM delivery d LEFT JOIN app_user u ON u.id = d.delivered_by WHERE job_card_id = $1", [jobId])).rows[0] ?? null;
  const requests = (await c.query(
    `SELECT pr.*, ${PR_STAGE_SQL} stage, i.part_no, i.description item_desc, u.full_name requested_name, fu.full_name follow_up_name, cu.full_name closed_name
       FROM part_request pr LEFT JOIN item i ON i.id = pr.item_id LEFT JOIN app_user u ON u.id = pr.requested_by
       LEFT JOIN app_user fu ON fu.id = pr.follow_up_by LEFT JOIN app_user cu ON cu.id = pr.closed_by
      WHERE pr.job_card_id = $1 ORDER BY pr.requested_at DESC`, [jobId])).rows;
  const extra = (await c.query(
    `SELECT x.*, u.full_name reported_name, h.full_name handled_name, l.description line_description FROM extra_work_report x
       LEFT JOIN app_user u ON u.id = x.reported_by LEFT JOIN app_user h ON h.id = x.handled_by LEFT JOIN job_line l ON l.id = x.job_line_id
      WHERE x.job_card_id = $1 ORDER BY x.status <> 'open', x.reported_at DESC`, [jobId])).rows;
  return { events: can(ctx, "workshop", "edit", branchId) || can(ctx, "jobs", "view", branchId) ? ev : [], byLine, byTech, totalMinutes, stdHours, assignments, amber, qc, delivery, requests, extra };
}

/** Workshop panel data for the job card page; the caller's job access is checked by getJob first. */
export async function jobWorkshop(ctx: Ctx, jobId: string) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT branch_id FROM job_card WHERE id = $1", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    const t = await jobTime(c, ctx, jobId, j.branch_id);
    const qcList = (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'qc_checklist' AND active ORDER BY sort")).rows;
    const deliveryList = (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'delivery_checklist' AND active ORDER BY sort")).rows;
    // CV-03: a company's approved drivers are offered as "Received by" at delivery.
    const drivers = (await c.query("SELECT d.name, d.mobile FROM customer_driver d JOIN job_card j ON j.customer_id = d.customer_id WHERE j.id = $1 AND d.active ORDER BY d.name", [jobId])).rows as { name: string; mobile: string | null }[];
    return { ...t, qcList, deliveryList, drivers, canSupervise: can(ctx, "workshop", "edit", j.branch_id) };
  });
}

// ---------- part requests (WS-08) ----------

/**
 * Where a part request stands, the same words for the technician, the advisor and the store (UAT retest, 3 Dec).
 * A part not in the approved work waits for the advisor to quote it; the customer's answer on the part line
 * that the advisor adds for it moves it on. Use as a column: ${PR_STAGE_SQL} stage (alias pr).
 */
export const PR_STAGE_SQL = `CASE WHEN pr.status IN ('issued','cancelled','not_needed','follow_up') THEN pr.status WHEN pr.status = 'open' THEN 'to_issue'
  ELSE coalesce((SELECT CASE WHEN l.approval_status = 'approved' THEN CASE WHEN l.issued_qty < l.qty THEN 'approved' ELSE 'issued' END
                             WHEN l.approval_status = 'pending' THEN 'quoted' WHEN l.approval_status = 'declined' THEN 'declined' ELSE 'quoted' END
                   FROM job_line l WHERE pr.item_id IS NOT NULL AND l.job_card_id = pr.job_card_id AND l.item_id = pr.item_id AND NOT l.removed
                    AND l.created_at >= pr.requested_at - interval '1 minute' ORDER BY l.created_at DESC LIMIT 1), 'to_quote') END`;
export const PR_STAGE: Record<string, { tech: string; advisor: string; store: string; tone: string }> = {
  to_quote: { tech: "Request sent · waiting for the service advisor", advisor: "Add it under Job lines (+ Add part) and send it to the customer", store: "Not approved yet: the service advisor quotes it to the customer first", tone: "amber" },
  quoted: { tech: "Quoted · waiting for the customer", advisor: "Sent to the customer: record their answer", store: "Waiting for the customer's approval", tone: "amber" },
  approved: { tech: "Customer approved · the store will issue it", advisor: "Approved: the store issues it", store: "Customer approved: issue it under Approved parts below", tone: "green" },
  to_issue: { tech: "Sent to the store", advisor: "Approved work: the store issues it", store: "Approved part: issue it", tone: "green" },
  declined: { tech: "Customer declined this part", advisor: "Customer declined: close the request", store: "Customer declined: do not issue", tone: "red" },
  issued: { tech: "Issued", advisor: "Issued", store: "Issued", tone: "" },
  cancelled: { tech: "Closed", advisor: "Closed", store: "Closed", tone: "" },
  not_needed: { tech: "Not required on this visit", advisor: "Not required on this visit", store: "Not required on this visit: nothing to issue", tone: "" },
  follow_up: { tech: "Kept for a later visit", advisor: "Follow up separately: quote it to the customer, then mark it done", store: "Follow-up with the service advisor: nothing to issue now", tone: "violet" },
};
/** The car has left or the job is over (alias j): its part requests are no longer store work. */
export const JOB_GONE_SQL = `(j.status IN ('delivered','closed','cancelled') OR j.delivered_at IS NOT NULL)`;
/** A request that still needs someone's decision: the store has not handed it out and nobody chose an outcome. */
export const PR_UNDECIDED = ["to_quote", "quoted", "approved", "to_issue"];

/**
 * Part requests on a job that are still open, settled first where the job lines already answer them:
 * the part was issued on a job line, or the customer declined it. Used before the car is handed over.
 */
export async function settleAndListOpenRequests(c: PoolClient, ctx: Ctx, jobId: string) {
  const rows = (await c.query(
    `SELECT pr.id, pr.qty, ${PR_STAGE_SQL} stage, coalesce(i.part_no || ' · ' || i.description, pr.description) part
       FROM part_request pr LEFT JOIN item i ON i.id = pr.item_id WHERE pr.job_card_id = $1 AND pr.status IN ('open','needs_quote') ORDER BY pr.requested_at`, [jobId])).rows;
  const open: { id: string; part: string; stage: string }[] = [];
  for (const r of rows) {
    if (r.stage === "issued") await c.query("UPDATE part_request SET status = 'issued', closed_by = $2, closed_at = now(), outcome_note = 'Issued on the job line' WHERE id = $1", [r.id, ctx.userId]);
    else if (r.stage === "declined") await c.query("UPDATE part_request SET status = 'not_needed', closed_by = $2, closed_at = now(), outcome_note = 'Customer declined the part' WHERE id = $1", [r.id, ctx.userId]);
    else open.push({ id: r.id, part: r.part, stage: r.stage });
  }
  return open;
}

/**
 * The outcome of a part request that will not be handed out now (UAT, 3 Dec): not required on this visit, or
 * followed up separately (owned by the person who chose it, until they mark it done). The request and its history stay;
 * nothing is issued, billed or quoted by this.
 */
export async function decidePartRequest(ctx: Ctx, id: string, outcome: "not_needed" | "follow_up" | "follow_up_done", note?: string) {
  return withTx(ctx, async (c) => {
    const pr = (await c.query("SELECT * FROM part_request WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!pr) throw notFound("Part request");
    if (!can(ctx, "jobs", "edit", pr.branch_id) && !can(ctx, "stock", "edit", pr.branch_id)) throw forbidden();
    const from = outcome === "follow_up_done" ? ["follow_up"] : outcome === "not_needed" ? ["open", "needs_quote", "follow_up"] : ["open", "needs_quote"];
    if (!from.includes(pr.status)) throw invalid(pr.status === "follow_up" && outcome === "follow_up" ? "This request is already kept for a follow-up." : "This part request is already closed.");
    const why = optStr(note);
    if (outcome === "follow_up") {
      await c.query("UPDATE part_request SET status = 'follow_up', follow_up_by = $2, follow_up_at = now(), outcome_note = $3 WHERE id = $1", [id, ctx.userId, why]);
    } else {
      await c.query("UPDATE part_request SET status = 'not_needed', closed_by = $2, closed_at = now(), outcome_note = coalesce($3, outcome_note) WHERE id = $1",
        [id, ctx.userId, why ?? (outcome === "follow_up_done" ? "Followed up" : null)]);
    }
    await audit(c, ctx, "part_request", pr.job_card_id, `part_request_${outcome}`, { request_id: id, from: pr.status, note: why }, pr.branch_id);
  });
}

/** "Need part" from the technician. A part already approved on the job goes to the store queue; a new part needs a quote first. */
export async function requestPart(ctx: Ctx, jobId: string, f: Record<string, unknown>) {
  const qty = parseDec(f.qty || "1", "Quantity", { min: "0.001", dp: 3 });
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT * FROM job_card WHERE id = $1", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    const mine = (await c.query(`SELECT 1 FROM job_line l WHERE l.job_card_id = $1 AND (l.technician_id = $2 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $2))`, [jobId, ctx.userId])).rowCount;
    if (!mine && !can(ctx, "jobs", "edit", j.branch_id) && !can(ctx, "workshop", "edit", j.branch_id)) throw forbidden();
    if (!ACTIVE_JOB.includes(j.status)) throw invalid("The job is closed.");
    const itemId = optStr(f.item_id);
    const desc = optStr(f.description);
    if (!itemId && !desc) throw invalid("Choose the part or describe it.");
    const line = itemId ? (await c.query(
      `SELECT id FROM job_line WHERE job_card_id = $1 AND item_id = $2 AND NOT removed AND approval_status = 'approved' AND issued_qty < qty ORDER BY line_no LIMIT 1`, [jobId, itemId])).rows[0] : null;
    const status = line ? "open" : "needs_quote";
    await c.query("INSERT INTO part_request (branch_id, job_card_id, job_line_id, item_id, description, qty, note, status, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [j.branch_id, jobId, line?.id ?? null, itemId, desc, qty.toFixed(3), optStr(f.note), status, ctx.userId]);
    await audit(c, ctx, "part_request", jobId, status, { item_id: itemId, qty: qty.toFixed(3) }, j.branch_id);
    return status;
  });
}

// ---------- extra work found (UAT, 29 Nov) ----------

/**
 * "Found extra work" from the technician: what they found, for the advisor to quote. Only a report and an alert:
 * no job line is added and nothing about the job changes, so the approved work, the store, clocking and the
 * invoice carry on as before. The advisor adds the work under Job lines and sends the revised quotation.
 */
export async function reportExtraWork(ctx: Ctx, jobId: string, f: Record<string, unknown>) {
  const what = str(f.description);
  if (!what) throw invalid("Say what extra work you found.", { field: "description" });
  if (what.length > 500) throw invalid("Keep the description under 500 characters; put more in the note.", { field: "description" });
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT * FROM job_card WHERE id = $1", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    const mine = (await c.query(`SELECT 1 FROM job_line l WHERE l.job_card_id = $1 AND (l.technician_id = $2 OR EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id AND a.technician_id = $2))`, [jobId, ctx.userId])).rowCount;
    if (!mine && !can(ctx, "jobs", "edit", j.branch_id) && !can(ctx, "workshop", "edit", j.branch_id)) throw forbidden();
    if (!ACTIVE_JOB.includes(j.status)) throw invalid("The job is closed. Tell the advisor directly.");
    const lineId = optStr(f.line_id);
    if (lineId && !(await c.query("SELECT 1 FROM job_line WHERE id = $1 AND job_card_id = $2", [lineId, jobId])).rowCount) throw invalid("That line is not on this job.");
    const r = await c.query("INSERT INTO extra_work_report (branch_id, job_card_id, job_line_id, description, note, reported_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [j.branch_id, jobId, lineId, what, optStr(f.note), ctx.userId]);
    await audit(c, ctx, "extra_work_report", r.rows[0].id, "create", { job: j.doc_no, description: what }, j.branch_id);
    return r.rows[0].id as string;
  });
}

/** The advisor closes a report: quoted (the work is on the job lines now) or dismissed (with a reason). */
export async function closeExtraWork(ctx: Ctx, id: string, status: string, note?: unknown) {
  if (!["quoted", "dismissed"].includes(status)) throw invalid("Choose quoted or not needed.");
  return withTx(ctx, async (c) => {
    const x = (await c.query("SELECT * FROM extra_work_report WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!x) throw notFound("Extra work report");
    if (!can(ctx, "jobs", "edit", x.branch_id)) throw forbidden();
    if (x.status !== "open") throw invalid("This report is already closed.");
    const n = optStr(note);
    if (status === "dismissed" && !n) throw invalid("Say why the extra work is not needed.", { field: "handled_note" });
    await c.query("UPDATE extra_work_report SET status = $2, handled_by = $3, handled_at = now(), handled_note = $4 WHERE id = $1", [id, status, ctx.userId, n]);
    await audit(c, ctx, "extra_work_report", id, status, { note: n }, x.branch_id);
  });
}

// ---------- quality check (WS-09) and delivery (WS-10) ----------

export async function recordQc(ctx: Ctx, jobId: string, results: Record<string, string>, notes: Record<string, string>, note?: string, delayReason?: string) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT * FROM job_card WHERE id = $1 FOR UPDATE", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    assertCan(ctx, "workshop", "edit", j.branch_id);
    if (j.status !== "quality_check") throw invalid("The job is not waiting for a quality check.");
    const list = (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'qc_checklist' AND active ORDER BY sort")).rows;
    const items = list.map((i) => {
      const r = results[i.code];
      if (!["done", "na", "failed"].includes(r)) throw invalid(`Mark "${i.name_en}" as Done, N/A or Failed.`);
      if (r === "failed" && !str(notes[i.code])) throw invalid(`Say what failed on "${i.name_en}".`);
      return { code: i.code, label: i.name_en, result: r, note: optStr(notes[i.code]) };
    });
    const pass = !items.some((i) => i.result === "failed");
    if (pass) {
      // Superfix rule (29 Nov): unanswered extra work stops the job before it becomes Ready.
      const waiting = await pendingExtraWork(c, jobId);
      if (waiting.length) throw invalid(`Extra work has no answer from the customer yet: ${waiting.join(", ")}. Quote it and record the customer's answer, or remove the line, first. The Next step box at the top of the job card shows where it is.`);
      // DL-02: a late job needs a delay reason before it moves on. It can be given in the quality check form itself.
      if (j.promised_at && new Date(j.promised_at) < new Date() && !j.delay_reason) {
        const why = str(delayReason);
        if (!why) throw invalid("This job is past its promised time. Choose the delay reason in the quality check form.");
        if (!(await c.query("SELECT 1 FROM lookup_value WHERE list = 'delay_reason' AND name_en = $1", [why])).rowCount) throw invalid("Choose a delay reason from the list.");
        await c.query("UPDATE job_card SET delay_reason = $2 WHERE id = $1", [jobId, why]);
      }
    }
    await c.query("INSERT INTO qc_check (branch_id, job_card_id, result, items, note, checked_by) VALUES ($1,$2,$3,$4,$5,$6)",
      [j.branch_id, jobId, pass ? "pass" : "fail", JSON.stringify(items), optStr(note), ctx.userId]);
    await setStatus(c, ctx, j, pass ? "ready" : "in_progress", pass ? "Quality check passed" : "Quality check failed");
    if (pass) await c.query("UPDATE job_card SET ready_at = now() WHERE id = $1", [jobId]);
    await audit(c, ctx, "job_card", jobId, pass ? "qc_pass" : "qc_fail", { failed: items.filter((i) => i.result === "failed").map((i) => i.label) }, j.branch_id);
    return pass;
  });
}

export async function deliver(ctx: Ctx, jobId: string, f: Record<string, unknown>) {
  return withTx(ctx, async (c) => {
    const j = (await c.query("SELECT * FROM job_card WHERE id = $1 FOR UPDATE", [jobId])).rows[0];
    if (!j) throw notFound("Job card");
    assertCan(ctx, "jobs", "edit", j.branch_id);
    if (!(j.status === "ready" || (j.status === "invoiced" && !j.delivered_at))) throw invalid("Only a job at Ready (or invoiced and not yet handed over) can be delivered.");
    // UAT, 3 Dec: a part request nobody decided on would stay in the store queue after the car has gone.
    const undecided = await settleAndListOpenRequests(c, ctx, jobId);
    if (undecided.length) throw invalid(`Decide the technician's part request first: ${undecided.map((r) => r.part).join(", ")}. Under Part requests on the job card, choose Not required this visit or Follow up separately.`);
    // IV-08 / PY-05: the car leaves only when paid, on credit terms within the limit, or released by a manager.
    const rel = await releaseStatus(c, jobId);
    if (!rel.basis) throw invalid(`AED ${rel.balance.toFixed(2)} is still owed on this job. Take payment first, or ask a manager to release the car on credit.`);
    const list = (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'delivery_checklist' AND active ORDER BY sort")).rows;
    const checklist = list.map((i) => ({ code: i.code, label: i.name_en, done: f[`chk_${i.code}`] === "on" }));
    const missing = checklist.filter((x) => !x.done);
    if (missing.length) throw invalid(`Tick every walkthrough item: ${missing.map((m) => m.label).join(", ")}.`);
    const oldParts = str(f.old_parts);
    if (!["returned", "disposed", "none"].includes(oldParts)) throw invalid("Say what happened to the old parts.");
    const odo = int(f.odometer_out, "Odometer out", 0, MAX_ODOMETER_KM);
    if (j.odometer_in !== null && j.odometer_in > MAX_ODOMETER_KM) throw invalid(`The check-in odometer of ${Number(j.odometer_in).toLocaleString("en-US")} km is too high. Correct it in the check-in on this job card first, then hand the car over.`);
    if (j.odometer_in !== null && odo < j.odometer_in) throw invalid("Odometer out is lower than the reading at check-in.");
    const sig = optStr(f.signature);
    if (sig && (!sig.startsWith("data:image/png;base64,") || sig.length > 400_000)) throw invalid("The signature could not be read. Sign again.");
    await c.query("INSERT INTO delivery (branch_id, job_card_id, checklist, old_parts, received_by_name, signature, odometer_out, delivered_by, balance_at_release, release_basis) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [j.branch_id, jobId, JSON.stringify(checklist), oldParts, required(f.received_by_name, "Received by"), sig, odo, ctx.userId, rel.balance.toFixed(2), rel.basis]);
    await c.query("UPDATE job_card SET delivered_at = now() WHERE id = $1", [jobId]);
    await c.query("UPDATE vehicle SET odometer = GREATEST(coalesce(odometer,0), $2) WHERE id = $1", [j.vehicle_id, odo]);
    if (j.status === "ready") await setStatus(c, ctx, j, "delivered", "Delivered to the customer");
    else {
      await c.query("INSERT INTO job_status_history (job_card_id, branch_id, from_status, to_status, reason, user_id) VALUES ($1,$2,$3,$3,$4,$5)",
        [jobId, j.branch_id, j.status, "Delivered to the customer", ctx.userId]);
      await maybeCloseJob(c, ctx, jobId);
    }
    await audit(c, ctx, "job_card", jobId, "delivered", { odometer_out: odo, old_parts: oldParts, release_basis: rel.basis, balance: rel.balance.toFixed(2) }, j.branch_id);
  });
}

// ---------- workshop board (WS-01) ----------

async function boardRows(c: PoolClient, branchId: string) {
  const jobs = (await c.query(
    `SELECT j.id, j.doc_no, j.status, j.promised_at, j.ready_at, j.delay_reason, v.make, v.model, v.registered_in, v.plate_code, v.plate_number, b.code bay_code,
            (SELECT string_agg(DISTINCT u.full_name, ', ') FROM job_line l LEFT JOIN job_assignment a ON a.job_line_id = l.id
               JOIN app_user u ON u.id = coalesce(a.technician_id, l.technician_id) WHERE l.job_card_id = j.id AND NOT l.removed) technicians,
            EXISTS (SELECT 1 FROM stock_commitment sc JOIN job_line l ON l.id = sc.job_line_id WHERE l.job_card_id = j.id AND sc.status = 'active' AND sc.back_ordered > 0) waiting_parts
       FROM job_card j JOIN vehicle v ON v.id = j.vehicle_id LEFT JOIN bay b ON b.id = j.bay_id
      WHERE j.branch_id = $1 AND j.status IN ('approved','awaiting_parts','in_progress','quality_check','ready','invoiced') AND NOT (j.status = 'invoiced' AND j.delivered_at IS NOT NULL)
      ORDER BY j.promised_at NULLS LAST, j.doc_no`, [branchId])).rows;
  const warn = Number(await getSetting(c, "workshop.job_warning_minutes", branchId, 30));
  const refresh = Number(await getSetting(c, "workshop.board_refresh_seconds", branchId, 30));
  const now = new Date();
  const work = await jobWorkState(c, jobs.map((j) => j.id as string));
  return {
    refresh,
    jobs: jobs.map((j) => ({ ...j, work: work[j.id], colour: ["ready", "invoiced"].includes(j.status) ? "green" : jobColour(j.promised_at, warn, now),
      minutesLeft: j.promised_at ? Math.round((+new Date(j.promised_at) - +now) / 60000) : null,
      waitingMin: ["ready", "invoiced"].includes(j.status) && j.ready_at ? Math.max(0, Math.round((+now - +new Date(j.ready_at)) / 60000)) : null })),
  };
}

export async function board(ctx: Ctx) {
  const b = ctx.currentBranchId;
  if (!b) throw invalid("Choose a branch first.");
  assertCan(ctx, "workshop", "view", b);
  return withTx(ctx, async (c) => {
    const br = (await c.query("SELECT code, name_en, board_token FROM branch WHERE id = $1", [b])).rows[0];
    return { ...(await boardRows(c, b)), branch: br, showToken: can(ctx, "workshop", "edit", b) || can(ctx, "settings", "edit", b) };
  });
}

/**
 * Home (5 Dec): the workshop board for Home. A user viewing all branches gets one board per branch that has
 * cars on site; everyone else gets the board of the branch chosen at the top, as on Workshop.
 */
export async function homeBoards(ctx: Ctx) {
  const all = ctx.allBranches && ctx.viewAll !== false;
  const ids = (all ? ctx.branchIds : ctx.currentBranchId ? [ctx.currentBranchId] : []).filter((b) => can(ctx, "workshop", "view", b));
  if (!ids.length) return null;
  return withTx(ctx, async (c) => {
    const brs = (await c.query("SELECT id, code, name_en FROM branch WHERE id = ANY($1::uuid[]) AND active ORDER BY code", [ids])).rows;
    const boards = [];
    for (const br of brs) {
      const r = await boardRows(c, br.id);
      if (all && !r.jobs.length) continue;
      boards.push({ ...r, branch: br });
    }
    return { all, boards, refresh: Math.min(...boards.map((x) => x.refresh), 30) };
  });
}

/** Full-screen board for a registered wall TV: the branch's board link works without signing in. */
export async function publicBoard(token: string) {
  if (!/^[0-9a-f]{24}$/.test(token)) return null;
  const br = await withAnonTx(async (c) => (await c.query("SELECT id, code, name_en FROM branch WHERE board_token = $1 AND active", [token])).rows[0]);
  if (!br) return null;
  return withBranchSystemTx(br.id, async (c) => ({ ...(await boardRows(c, br.id)), branch: br }));
}

export async function newBoardLink(ctx: Ctx) {
  const b = ctx.currentBranchId;
  if (!b) throw invalid("Choose a branch first.");
  if (!can(ctx, "settings", "edit", b) && !can(ctx, "workshop", "edit", b)) throw forbidden();
  return withTx(ctx, async (c) => {
    await c.query("UPDATE branch SET board_token = encode(gen_random_bytes(12), 'hex') WHERE id = $1", [b]);
    await audit(c, ctx, "branch", b, "board_link_changed", {}, b);
  });
}

export const minutesText = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
export { D };

// ---------- technician time timeline (demo "Technician time") ----------
export type Seg = { kind: "work" | "pause"; from: number; to: number; job: string; jobId: string; line: string; reason?: string | null; tone?: "ok" | "near" | "over" };

/**
 * Every clock in, pause and clock out at this branch on one day, as bars per technician, with the
 * standard time of each job line. Efficiency counts lines clocked out that day: standard / actual.
 */
export async function techTimeline(ctx: Ctx, day: string) {
  const b = ctx.currentBranchId;
  if (!b) throw invalid("Choose a branch first.");
  assertCan(ctx, "workshop", "view", b);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw invalid("Date is not valid.");
  return withTx(ctx, async (c) => {
    const span = (await c.query(`SELECT extract(epoch FROM ($1::date)::timestamp AT TIME ZONE 'Asia/Dubai') * 1000 s, extract(epoch FROM now()) * 1000 n`, [day])).rows[0];
    const start = Number(span.s), end = start + 86400000, now = Number(span.n);
    const techs = (await c.query(
      `SELECT u.id, u.full_name FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id JOIN role r ON r.id = ubr.role_id
        WHERE r.code = 'technician' AND ubr.branch_id = $1 AND u.status = 'active' ORDER BY u.full_name`, [b])).rows;
    // All events of lines touched today (earlier days too, so the running total against standard is right).
    const ev = (await c.query(
      `SELECT e.technician_id, e.job_line_id, e.kind, e.reason, extract(epoch FROM e.at) * 1000 t, j.id job_id, j.doc_no, l.description, coalesce(l.standard_hours, 0) std
         FROM time_event e JOIN job_card j ON j.id = e.job_card_id JOIN job_line l ON l.id = e.job_line_id
        WHERE e.branch_id = $1 AND e.job_line_id IN (SELECT job_line_id FROM time_event WHERE branch_id = $1 AND at >= to_timestamp($2 / 1000.0) AND at < to_timestamp($3 / 1000.0))
        ORDER BY e.technician_id, e.at, e.created_at`, [b, start, end])).rows;
    const reasons = Object.fromEntries((await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'pause_reason'")).rows.map((r) => [r.code, r.name_en]));
    const stop = Math.min(now, end);
    type LineAcc = { worked: number; std: number; outToday: boolean; tech: string };
    const lines = new Map<string, LineAcc>();
    const segs = new Map<string, Seg[]>();
    const pauseBy = new Map<string, number>();
    // Walk each technician's events: a work bar runs from clock in or resume to pause or clock out.
    const byTech = new Map<string, typeof ev>();
    for (const e of ev) { if (!byTech.has(e.technician_id)) byTech.set(e.technician_id, []); byTech.get(e.technician_id)!.push(e); }
    for (const [tech, list] of byTech) {
      const open = new Map<string, { kind: "work" | "pause"; from: number; reason?: string | null }>();
      const out: Seg[] = [];
      const close = (lineId: string, at: number, e: (typeof ev)[number]) => {
        const o = open.get(lineId); if (!o) return;
        open.delete(lineId);
        const acc = lines.get(lineId) ?? { worked: 0, std: Number(e.std) * 3600000, outToday: false, tech };
        if (o.kind === "work") acc.worked += at - o.from;
        lines.set(lineId, acc);
        const from = Math.max(o.from, start), to = Math.min(at, end);
        if (to > from) {
          const tone = o.kind === "work" && acc.std > 0 ? (acc.worked > acc.std ? "over" : acc.worked >= acc.std * 0.85 ? "near" : "ok") : "ok";
          out.push({ kind: o.kind, from, to, job: e.doc_no, jobId: e.job_id, line: e.description, reason: o.reason ? reasons[o.reason] ?? o.reason : null, tone });
        }
      };
      for (const e of list) {
        const t = Number(e.t);
        if (e.kind === "clock_in" || e.kind === "resume") { close(e.job_line_id, t, e); open.set(e.job_line_id, { kind: "work", from: t }); }
        else if (e.kind === "pause") { close(e.job_line_id, t, e); open.set(e.job_line_id, { kind: "pause", from: t, reason: e.reason }); }
        else if (e.kind === "clock_out") {
          close(e.job_line_id, t, e);
          if (t >= start && t < end) { const acc = lines.get(e.job_line_id); if (acc) acc.outToday = true; }
        }
      }
      for (const [lineId] of [...open]) { const last = list.filter((x) => x.job_line_id === lineId).at(-1)!; close(lineId, stop, last); }
      segs.set(tech, out.filter((s) => s.to > start && s.from < end));
    }
    // UAT, 3 Dec: lines clocked together share the time (by standard hours), so a line's worked time and the
    // efficiency are not multiplied; the bars stay as clocked.
    for (const [, list] of byTech) {
      const std: Record<string, number> = {};
      for (const e of list) std[e.job_line_id] = Number(e.std);
      const split = splitLineMinutes(list.map((e) => ({ kind: e.kind, at: new Date(Number(e.t)), job_line_id: e.job_line_id })), std, new Date(stop));
      for (const [lineId, m] of Object.entries(split)) { const acc = lines.get(lineId); if (acc) acc.worked = m * 60000; }
    }
    for (const ss of segs.values()) {
      const by = new Map<string, [number, number][]>();
      for (const x of ss) if (x.kind === "pause") { const r = x.reason ?? "Other"; by.set(r, [...(by.get(r) ?? []), [x.from, x.to]]); }
      for (const [r, iv] of by) pauseBy.set(r, (pauseBy.get(r) ?? 0) + mergedMs(iv));
    }
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    const done = [...lines.values()].filter((l) => l.outToday && l.std > 0);
    const eff = (ls: LineAcc[]) => { const w = sum(ls.map((l) => l.worked)); return w > 0 ? Math.round((sum(ls.map((l) => l.std)) / w) * 100) : null; };
    const worked = sum([...segs.values()].map((ss) => mergedMs(ss.filter((s) => s.kind === "work").map((s) => [s.from, s.to] as [number, number]))));
    const paused = sum([...segs.values()].map((ss) => mergedMs(ss.filter((s) => s.kind === "pause").map((s) => [s.from, s.to] as [number, number]))));
    const stdBooked = sum([...lines.values()].map((l) => l.std));
    return {
      start, end, now, techs: techs.map((t) => ({ ...t, segs: segs.get(t.id) ?? [], eff: eff(done.filter((l) => l.tech === t.id)) })),
      kpi: { eff: eff(done), worked, paused, stdBooked, over: [...lines.values()].filter((l) => l.std > 0 && l.worked > l.std).length },
      pauses: [...pauseBy].sort((a, b) => b[1] - a[1]),
    };
  });
}

/**
 * The extra work this technician reported, with where it stands in plain words (UAT, 2 Dec: the technician could
 * not tell whether the customer had been asked or had said yes). Last 14 days and anything still open.
 */
export async function myExtraReports(ctx: Ctx) {
  return withTx(ctx, async (c) => (await c.query(
    `SELECT x.id, x.description, x.status, x.reported_at, x.handled_note, j.id job_id, j.doc_no, v.registered_in, v.plate_code, v.plate_number,
            l.approval_status line_status, l.technician_id = $1 mine,
            CASE WHEN x.status = 'open' THEN 'with_advisor'
                 WHEN x.status = 'dismissed' THEN 'not_needed'
                 WHEN l.approval_status = 'approved' THEN 'approved'
                 WHEN l.approval_status = 'deferred' THEN 'declined'
                 WHEN q.status = 'sent' THEN 'waiting_customer'
                 ELSE 'being_quoted' END stage
       FROM extra_work_report x JOIN job_card j ON j.id = x.job_card_id JOIN vehicle v ON v.id = j.vehicle_id
       LEFT JOIN job_line l ON l.id = x.quoted_line_id
       LEFT JOIN LATERAL (SELECT qq.status FROM quotation_line ql JOIN quotation qq ON qq.id = ql.quotation_id WHERE ql.job_line_id = l.id ORDER BY qq.revision DESC LIMIT 1) q ON true
      WHERE x.reported_by = $1 AND (x.status = 'open' OR x.reported_at > now() - interval '14 days')
      ORDER BY x.reported_at DESC LIMIT 20`, [ctx.userId])).rows);
}

/** Plain words for where a reported piece of extra work stands. */
export const EXTRA_STAGE: Record<string, [string, string]> = {
  with_advisor: ["With the advisor", "amber"],
  being_quoted: ["Advisor is preparing the price", "amber"],
  waiting_customer: ["Sent to the customer, waiting for their answer", "amber"],
  approved: ["Customer approved: it is on your jobs", "green"],
  declined: ["Customer declined", "red"],
  not_needed: ["Not needed", "grey"],
};
