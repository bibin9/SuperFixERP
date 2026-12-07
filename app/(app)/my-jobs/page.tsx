import type { ReactNode } from "react";
import { requireCtx } from "@/lib/session";
import { myJobs, minutesText, myExtraReports, EXTRA_STAGE, myPartRequests, PR_STAGE } from "@/lib/services/workshop";
import { masters, stockText } from "@/lib/services/masters";
import { clockJobAction, partRequestAction } from "@/app/actions-ops";
import { Popup } from "@/components/Popup";
import { Flash, PageHead, Link, Plate, label } from "@/components/ui";
import { tabletLockAction } from "@/app/actions";
import { canAnywhere } from "@/lib/access";
import { requestsOf } from "@/lib/services/quote-flow";
import { IdleLock } from "@/components/IdleLock";
import { ExtraWorkButton } from "@/components/ExtraWorkButton";
import { AutoRefresh } from "@/components/AutoRefresh";

/** The customer's concerns for a task, without repeating the task itself or each other (older records repeat them). */
function concernsFor(j: { description?: string | null; for_request?: string | null; enquiry_asked?: string | null; complaints?: string | null; deferred_concerns?: string[] | null }) {
  const task = (j.description ?? "").toLowerCase();
  const all = j.for_request ? [j.for_request] : requestsOf(j.enquiry_asked, j.complaints);
  // A concern put off to a later visit is not today's work (UAT line check, 3 Dec).
  const seen = new Set<string>((j.deferred_concerns ?? []).map((c) => c.toLowerCase().trim()));
  return all.filter((c) => { const k = c.toLowerCase().trim(); if (!k || seen.has(k) || task.includes(k)) return false; seen.add(k); return true; });
}

/** Technician phone screen (WS-04, UX-02): big buttons, one card per job card. */
export default async function MyJobs({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [jobs, extra, parts] = await Promise.all([myJobs(ctx), myExtraReports(ctx), myPartRequests(ctx)]);
  const m = await masters(ctx);
  const reasons = m.lookups.filter((l) => l.list === "pause_reason");
  const canJob = canAnywhere(ctx, "jobs", "view");
  const askSwitch = sp.switch && sp.err && /Switch to this job/.test(sp.err) ? sp.switch : null;
  // Group my lines by job card, keeping the order (promised time, then job), new work first and finished jobs last.
  const byJob = new Map<string, { job: (typeof jobs)[number]; lines: (typeof jobs)[number][] }>();
  for (const l of jobs) { const g = byJob.get(l.job_id) ?? { job: l, lines: [] }; g.lines.push(l); byJob.set(l.job_id, g); }
  const rank = (g: { lines: { state: string }[] }) => g.lines.every((l) => l.state === "done") ? 2 : g.lines.some((l) => l.state === "not_started") ? 0 : 1;
  const cards = [...byJob.values()].sort((a, b) => rank(a) - rank(b));
  return (
    <>
      <PageHead title="My jobs" sub={`Only your work: ${cards.length} job card${cards.length === 1 ? "" : "s"} assigned to you`}>
        {ctx.pinOnly && <IdleLock minutes={2} action={tabletLockAction} />}
        <AutoRefresh seconds={30} />
      </PageHead>
      <Flash sp={askSwitch ? { ok: sp.ok } : sp} />
      {!jobs.length && (
        <div className="card empty-state">
          <b>No work is assigned to you right now.</b>
          <p className="muted small">The foreman assigns jobs from the job card. New work appears here by itself, so you can keep this screen open.</p>
          {canAnywhere(ctx, "workshop", "view") && <Link className="btn ghost" href="/workshop">View workshop board</Link>}
        </div>
      )}
      {/* One card per job card (UAT, 3 Dec): one tap clocks in, pauses or finishes all my work on it. New work first;
          the page re-reads every 30 seconds, so newly approved work appears by itself. */}
      {cards.map(({ job: j, lines }) => {
        const st = (s: string) => lines.filter((l) => l.state === s);
        const working = st("working"), paused = st("paused"), fresh = st("not_started"), done = st("done");
        // Codex UAT, 3 Dec: after a failed quality check the finished work shows as rework, with Start rework.
        const rework = lines.filter((l) => l.rework);
        // UAT, 3 Dec: one time for the whole job card; lines clocked together are counted once.
        const total = j.job_minutes, std = Math.round(j.job_std * 100) / 100;
        const startLabel = lines.length === 1 ? (paused.length ? "Resume" : "Clock in") : working.length ? `Start the new work too (${fresh.length + paused.length})` : !fresh.length ? `Resume all (${paused.length})` : `Clock in on all (${fresh.length + paused.length})`;
        const clockForm = (kind: string, children: ReactNode, extra?: ReactNode) => (
          <form action={clockJobAction}><input type="hidden" name="job_id" value={j.job_id} /><input type="hidden" name="kind" value={kind} />
            <input type="hidden" name="$back" value={kind === "clock_in" ? `/my-jobs?switch=${j.job_id}` : "/my-jobs"} />{extra}{children}</form>);
        return (
        <div key={j.job_id} className={`techjob${fresh.length ? " new" : ""}`}>
          <div className="row"><Plate v={j} />{fresh.length > 0 && <span className="pill blue">{fresh.length === lines.length ? "New" : `${fresh.length} new`}</span>}<span className={`pill ${j.job_colour}`}>{minutesText(total)}{std ? ` / ${std} h` : ""}</span></div>
          <div className="small">{j.make} {j.model} · {canJob ? <Link href={`/jobs/${j.job_id}`}>{j.doc_no}</Link> : <b>{j.doc_no}</b>}{j.bay_code ? ` · bay ${j.bay_code}` : ""}</div>
          {lines.map((l) => { const c = concernsFor(l); return (
            <div key={l.line_id} className="tj-line">
              <div className="tj-task">{l.description}{l.extra_work && <> <span className="pill violet">Extra work, customer approved</span></>}</div>
              {c.length > 0 && <div className="small"><b>Customer&apos;s concern:</b> {c.join("; ")}</div>}
              <div className={`small tj-state ${l.state}`}>{l.state === "working" ? "Working" : l.state === "paused" ? `Paused: ${label(l.pauseReason)}` : l.rework ? "Rework required" : l.state === "done" ? "Work finished" : "Not started yet"}</div>
            </div>); })}
          {rework.length > 0 && <div className="flash err small" style={{ margin: "8px 0" }}><b>Rework required.</b> The quality check failed: {j.qcFailed.map((q: { label: string; note?: string }) => `${q.label}${q.note ? ` (${q.note})` : ""}`).join(", ")}. Fix it, then tap Work finished.</div>}
          {done.length === lines.length && !rework.length && j.qcFailed.length > 0 && <div className="small"><b>Next:</b> rework finished. The branch user checks the car again (quality check).</div>}
          {done.length === lines.length && !rework.length && !j.qcFailed.length && <div className="small"><b>Next:</b> {j.work?.allDone ? "all work on this job is finished. The branch user sends it to the quality check." : `other work on ${j.doc_no} is still open${j.work ? ` (${[...new Set([...j.work.working, ...j.work.paused, ...j.work.waiting])].join(", ")})` : ""}. The job goes to the quality check when that is finished too.`}</div>}
          {j.qcFailed.length > 0 && !rework.length && <div className="small" style={{ color: "var(--late)" }}>Earlier quality check failed: {j.qcFailed.map((q: { label: string; note?: string }) => `${q.label}${q.note ? ` (${q.note})` : ""}`).join(", ")}</div>}
          {askSwitch === j.job_id && <div className="flash err">{sp.err}
            {clockForm("clock_in", <button className="btn big">Yes, switch to this job</button>, <input type="hidden" name="confirm" value="1" />)}</div>}
          {(fresh.length > 0 || paused.length > 0) && clockForm("clock_in", <button className="btn green big">{startLabel}</button>)}
          {working.length > 0 && clockForm("pause", <button className="btn amber big">Pause</button>,
            <select name="reason" data-add="list:pause_reason" required defaultValue="" aria-label="Pause reason" style={{ marginTop: 8, minHeight: 48 }}><option value="" disabled>Pause reason</option>{reasons.map((r) => <option key={r.code} value={r.code}>{r.name_en}</option>)}</select>)}
          {(working.length > 0 || paused.length > 0) && clockForm("clock_out", <button className="btn ghost big">Work finished (clock out)</button>)}
          {rework.length > 0 && clockForm("clock_in", <button className="btn green big">Start rework</button>)}
          {done.length === lines.length && !rework.length && clockForm("clock_in", <button className="btn ghost sm">Not finished after all? Clock in again</button>)}
          <ExtraWorkButton id={`extra-${j.job_id}`} jobId={j.job_id} back="/my-jobs" className="btn ghost big" />
          {/* UAT, 3 Dec: the part request opens here; the job card page is not the technician's screen. */}
          <Popup id={`part-${j.job_id}`} title="Ask the store for a part" label="Need part" className="btn ghost big">
            <form action={partRequestAction}>
              <input type="hidden" name="job_id" value={j.job_id} /><input type="hidden" name="$back" value="/my-jobs" />
              <p className="small muted">For {canAnywhere(ctx, "jobs", "view") && !ctx.pinOnly ? <Link className="plink" href={`/jobs/${j.job_id}`}>{j.doc_no}</Link> : j.doc_no}. The store gives out a part the customer already approved; a new part goes to the advisor to quote first.</p>
              <div className="field"><label>Part</label><select name="item_id" defaultValue="" data-add="off"><option value="">Part not in the list (describe it)</option>{m.items.map((i) => <option key={i.id} value={i.id} data-codes={i.codes}>{i.part_no} · {i.description}{i.brand ? ` · ${i.brand}` : ""}{stockText(i)}</option>)}</select></div>
              <div className="row"><div className="field"><label>Quantity</label><input name="qty" defaultValue="1" inputMode="decimal" /></div>
                <div className="field"><label>Part needed (if not in the list)</label><input name="description" placeholder="For example: rear wiper blade, 16 inch" /></div></div>
              <div className="field"><label>Note</label><input name="note" /></div>
              <button className="btn green big">Send the request</button>
            </form>
          </Popup>
        </div>
        ); })}
      {parts.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2>Parts you asked for</h2>
          {parts.map((x) => { const st = PR_STAGE[x.stage] ?? PR_STAGE.to_quote; return (
            <div key={x.id} className="small" style={{ padding: "6px 0", borderBottom: "1px solid var(--line, #eee)" }}>
              <b>{x.part}</b> × {Number(x.qty)} · {x.doc_no} <span className={`pill ${st.tone}`}>{st.tech}</span>
            </div>); })}
        </div>
      )}
      {extra.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2>Extra work you reported</h2>
          <p className="small muted">When the customer approves it, it is added to your jobs above by itself. Carry on with the approved work meanwhile.</p>
          {extra.map((x) => { const [t, tone] = EXTRA_STAGE[x.stage] ?? [x.stage, ""]; return (
            <div key={x.id} className="small" style={{ padding: "6px 0", borderBottom: "1px solid var(--line, #eee)" }}>
              <b>{x.description}</b> · {canJob ? <Link href={`/jobs/${x.job_id}`}>{x.doc_no}</Link> : <b>{x.doc_no}</b>} <span className={`pill ${tone}`}>{t}</span>
              {x.stage === "not_needed" && x.handled_note && <div className="muted">{x.handled_note}</div>}
            </div>); })}
        </div>
      )}
    </>
  );
}
