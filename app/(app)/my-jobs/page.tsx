import { requireCtx } from "@/lib/session";
import { myJobs, minutesText, myExtraReports, EXTRA_STAGE, myPartRequests, PR_STAGE } from "@/lib/services/workshop";
import { masters, stockText } from "@/lib/services/masters";
import { clockAction, partRequestAction } from "@/app/actions-ops";
import { Popup } from "@/components/Popup";
import { Flash, PageHead, Link, Plate, label } from "@/components/ui";
import { tabletLockAction } from "@/app/actions";
import { canAnywhere } from "@/lib/access";
import { requestsOf } from "@/lib/services/quote-flow";
import { IdleLock } from "@/components/IdleLock";
import { ExtraWorkButton } from "@/components/ExtraWorkButton";
import { AutoRefresh } from "@/components/AutoRefresh";

/** The customer's concerns for a task, without repeating the task itself or each other (older records repeat them). */
function concernsFor(j: { description?: string | null; for_request?: string | null; enquiry_asked?: string | null; complaints?: string | null }) {
  const task = (j.description ?? "").toLowerCase();
  const all = j.for_request ? [j.for_request] : requestsOf(j.enquiry_asked, j.complaints);
  const seen = new Set<string>();
  return all.filter((c) => { const k = c.toLowerCase().trim(); if (!k || seen.has(k) || task.includes(k)) return false; seen.add(k); return true; });
}

/** Technician phone screen (WS-04, UX-02): big buttons, one job at a time. */
export default async function MyJobs({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [jobs, extra, parts] = await Promise.all([myJobs(ctx), myExtraReports(ctx), myPartRequests(ctx)]);
  const m = await masters(ctx);
  const reasons = m.lookups.filter((l) => l.list === "pause_reason");
  const canJob = canAnywhere(ctx, "jobs", "view");
  const askSwitch = sp.switch && sp.err && /Switch to this job/.test(sp.err) ? sp.switch : null;
  return (
    <>
      <PageHead title="My jobs" sub={`Only your work: ${jobs.length} job line${jobs.length === 1 ? "" : "s"} assigned to you`}>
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
      {/* New work first: assigned to me and not started yet. The page re-reads every 30 seconds, so new work appears by itself. */}
      {[...jobs].sort((a, b) => (Number(a.state === "done") - Number(b.state === "done")) || (Number(b.state === "not_started") - Number(a.state === "not_started"))).map((j) => (
        <div key={j.line_id} className={`techjob${j.state === "not_started" ? " new" : ""}`}>
          <div className="row"><Plate v={j} />{j.state === "not_started" && <span className="pill blue">New</span>}<span className={`pill ${j.colour}`}>{minutesText(j.minutes)}{j.standard_hours ? ` / ${Number(j.standard_hours)} h` : ""}</span></div>
          <div className="small">{j.make} {j.model} · {canJob ? <Link href={`/jobs/${j.job_id}`}>{j.doc_no}</Link> : <b>{j.doc_no}</b>}{j.bay_code ? ` · bay ${j.bay_code}` : ""}</div>
          {/* UAT retest, 3 Dec: the task is the title; the customer's concern shows once, and only when it adds something. */}
          <div className="tj-task">{j.description}{j.extra_work && <> <span className="pill violet">Extra work, customer approved</span></>}</div>
          {(() => { const c = concernsFor(j); return c.length > 0 && <div className="small"><b>Customer&apos;s concern:</b> {c.join("; ")}</div>; })()}
          <div className={`small tj-state ${j.state}`}>{j.state === "working" ? "Working" : j.state === "paused" ? `Paused: ${label(j.pauseReason)}` : j.state === "done" ? "Work finished" : "Not started yet: tap Clock in when you begin"}</div>
          {j.state === "done" && <div className="small"><b>Next:</b> {j.work?.allDone ? "all work on this job is finished. The branch user sends it to the quality check." : `other work on ${j.doc_no} is still open${j.work ? ` (${[...new Set([...j.work.working, ...j.work.paused, ...j.work.waiting])].join(", ")})` : ""}. The job goes to the quality check when that is finished too.`}</div>}
          {j.qcFailed.length > 0 && <div className="small" style={{ color: "var(--late)" }}>Quality check failed: {j.qcFailed.map((q: { label: string; note?: string }) => `${q.label}${q.note ? ` (${q.note})` : ""}`).join(", ")}</div>}
          {askSwitch === j.line_id && <div className="flash err">{sp.err}
            <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value={j.state === "paused" ? "resume" : "clock_in"} /><input type="hidden" name="confirm" value="1" />
              <button className="btn big">Yes, switch to this job</button></form></div>}
          {j.state === "not_started" && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="clock_in" /><input type="hidden" name="$back" value={`/my-jobs?switch=${j.line_id}`} /><button className="btn green big">Clock in</button></form>}
          {j.state === "done" && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="clock_in" /><input type="hidden" name="$back" value={`/my-jobs?switch=${j.line_id}`} /><button className="btn ghost sm">Not finished after all? Clock in again</button></form>}
          {j.state === "paused" && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="resume" /><input type="hidden" name="$back" value={`/my-jobs?switch=${j.line_id}`} /><button className="btn green big">Resume</button></form>}
          {j.state === "working" && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="pause" />
            <select name="reason" data-add="list:pause_reason" required defaultValue="" aria-label="Pause reason" style={{ marginTop: 8, minHeight: 48 }}><option value="" disabled>Pause reason</option>{reasons.map((r) => <option key={r.code} value={r.code}>{r.name_en}</option>)}</select>
            <button className="btn amber big">Pause</button></form>}
          {(j.state === "working" || j.state === "paused") && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="clock_out" /><button className="btn ghost big">Work finished (clock out)</button></form>}
          <ExtraWorkButton id={`extra-${j.line_id}`} jobId={j.job_id} lineId={j.line_id} back="/my-jobs" className="btn ghost big" />
          {/* UAT, 3 Dec: the part request opens here; the job card page is not the technician's screen. */}
          <Popup id={`part-${j.line_id}`} title="Ask the store for a part" label="Need part" className="btn ghost big">
            <form action={partRequestAction}>
              <input type="hidden" name="job_id" value={j.job_id} /><input type="hidden" name="$back" value="/my-jobs" />
              <p className="small muted">For {j.doc_no}. The store gives out a part the customer already approved; a new part goes to the advisor to quote first.</p>
              <div className="field"><label>Part</label><select name="item_id" defaultValue="" data-add="off"><option value="">Part not in the list (describe it)</option>{m.items.map((i) => <option key={i.id} value={i.id} data-codes={i.codes}>{i.part_no} · {i.description}{stockText(i)}</option>)}</select></div>
              <div className="row"><div className="field"><label>Quantity</label><input name="qty" defaultValue="1" inputMode="decimal" /></div>
                <div className="field"><label>Part needed (if not in the list)</label><input name="description" placeholder="For example: rear wiper blade, 16 inch" /></div></div>
              <div className="field"><label>Note</label><input name="note" /></div>
              <button className="btn green big">Send the request</button>
            </form>
          </Popup>
        </div>
      ))}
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
