import { requireCtx } from "@/lib/session";
import { myJobs, minutesText, myExtraReports, EXTRA_STAGE } from "@/lib/services/workshop";
import { masters } from "@/lib/services/masters";
import { clockAction } from "@/app/actions-ops";
import { Flash, PageHead, Link, Plate, label } from "@/components/ui";
import { setPinAction, tabletLockAction } from "@/app/actions";
import { IdleLock } from "@/components/IdleLock";
import { ExtraWorkButton } from "@/components/ExtraWorkButton";
import { AutoRefresh } from "@/components/AutoRefresh";

/** Technician phone screen (WS-04, UX-02): big buttons, one job at a time. */
export default async function MyJobs({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [jobs, extra] = await Promise.all([myJobs(ctx), myExtraReports(ctx)]);
  const m = await masters(ctx);
  const reasons = m.lookups.filter((l) => l.list === "pause_reason");
  const askSwitch = sp.switch && sp.err && /Switch to this job/.test(sp.err) ? sp.switch : null;
  return (
    <>
      <PageHead title="My jobs" sub={`${jobs.length} line${jobs.length === 1 ? "" : "s"} assigned to you`}>
        {ctx.pinOnly && <IdleLock minutes={2} action={tabletLockAction} />}
        <AutoRefresh seconds={30} />
      </PageHead>
      <Flash sp={askSwitch ? { ok: sp.ok } : sp} />
      {!jobs.length && <p className="muted">No work is assigned to you right now.</p>}
      {/* New work first: assigned to me and not started yet. The page re-reads every 30 seconds, so new work appears by itself. */}
      {[...jobs].sort((a, b) => Number(b.state === "not_started") - Number(a.state === "not_started")).map((j) => (
        <div key={j.line_id} className={`techjob${j.state === "not_started" ? " new" : ""}`}>
          <div className="row"><Plate v={j} />{j.state === "not_started" && <span className="pill blue">New</span>}<span className={`pill ${j.colour}`}>{minutesText(j.minutes)}{j.standard_hours ? ` / ${Number(j.standard_hours)} h` : ""}</span></div>
          <div className="small">{j.make} {j.model} · <Link href={`/jobs/${j.job_id}`}>{j.doc_no}</Link>{j.bay_code ? ` · bay ${j.bay_code}` : ""}</div>
          <div style={{ marginTop: 4 }}>{j.description}{j.extra_work && <> <span className="pill violet">Extra work, customer approved</span></>}</div>
          {(j.complaints || j.enquiry_asked) && <div className="small" style={{ whiteSpace: "pre-wrap" }}>{j.enquiry_asked && <><b>Customer asked for:</b> {j.enquiry_asked}. </>}{j.complaints && <><b>Complaints:</b> {j.complaints}</>}</div>}
          <div className="small muted">{j.state === "working" ? "Working" : j.state === "paused" ? `Paused: ${label(j.pauseReason)}` : j.state === "done" ? "Clocked out" : "Not started yet: tap Clock in when you begin"}</div>
          {j.qcFailed.length > 0 && <div className="small" style={{ color: "var(--late)" }}>Quality check failed: {j.qcFailed.map((q: { label: string; note?: string }) => `${q.label}${q.note ? ` (${q.note})` : ""}`).join(", ")}</div>}
          {askSwitch === j.line_id && <div className="flash err">{sp.err}
            <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value={j.state === "paused" ? "resume" : "clock_in"} /><input type="hidden" name="confirm" value="1" />
              <button className="btn big">Yes, switch to this job</button></form></div>}
          {(j.state === "not_started" || j.state === "done") && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="clock_in" /><input type="hidden" name="$back" value={`/my-jobs?switch=${j.line_id}`} /><button className="btn green big">Clock in</button></form>}
          {j.state === "paused" && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="resume" /><input type="hidden" name="$back" value={`/my-jobs?switch=${j.line_id}`} /><button className="btn green big">Resume</button></form>}
          {j.state === "working" && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="pause" />
            <select name="reason" data-add="list:pause_reason" required defaultValue="" aria-label="Pause reason" style={{ marginTop: 8, minHeight: 48 }}><option value="" disabled>Pause reason</option>{reasons.map((r) => <option key={r.code} value={r.code}>{r.name_en}</option>)}</select>
            <button className="btn amber big">Pause</button></form>}
          {(j.state === "working" || j.state === "paused") && <form action={clockAction}><input type="hidden" name="line_id" value={j.line_id} /><input type="hidden" name="kind" value="clock_out" /><button className="btn ghost big">Clock out (work finished)</button></form>}
          <ExtraWorkButton id={`extra-${j.line_id}`} jobId={j.job_id} lineId={j.line_id} back="/my-jobs" className="btn ghost big" />
          <Link className="btn ghost big" href={`/jobs/${j.job_id}#parts`} style={{ textAlign: "center", lineHeight: "54px", padding: 0 }}>Need part</Link>
        </div>
      ))}
      {extra.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2>Extra work you reported</h2>
          <p className="small muted">When the customer approves it, it is added to your jobs above by itself. Carry on with the approved work meanwhile.</p>
          {extra.map((x) => { const [t, tone] = EXTRA_STAGE[x.stage] ?? [x.stage, ""]; return (
            <div key={x.id} className="small" style={{ padding: "6px 0", borderBottom: "1px solid var(--line, #eee)" }}>
              <b>{x.description}</b> · <Link href={`/jobs/${x.job_id}`}>{x.doc_no}</Link> <span className={`pill ${tone}`}>{t}</span>
              {x.stage === "not_needed" && x.handled_note && <div className="muted">{x.handled_note}</div>}
            </div>); })}
        </div>
      )}
      {!ctx.pinOnly && (
        <details className="card" style={{ marginTop: 16 }}>
          <summary><b>Set my tablet PIN</b> <span className="muted small">for the shared bay tablet</span></summary>
          <form action={setPinAction} className="row" style={{ alignItems: "flex-end", marginTop: 10 }}>
            <div className="field" style={{ margin: 0 }}><label htmlFor="pin">New PIN (4 digits)</label><input id="pin" name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" /></div>
            <div className="field" style={{ margin: 0 }}><label htmlFor="pin2">Type it again</label><input id="pin2" name="pin2" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" /></div>
            <button className="btn shrink">Save PIN</button>
          </form>
          <p className="small muted">Do not use an easy PIN like 1234 or 0000, and do not tell anyone. Five wrong tries lock the account for 15 minutes.</p>
        </details>
      )}
    </>
  );
}
