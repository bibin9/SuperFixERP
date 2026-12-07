import { stockText } from "@/lib/services/masters";
import { PR_STAGE, PR_UNDECIDED } from "@/lib/services/workshop";
import { PartRequestOutcome } from "@/components/PartRequestOutcome";
import { ScanBox } from "@/components/ScanBox";
import type { Ctx } from "@/lib/access";
import { can } from "@/lib/access";
import { jobWorkshop, minutesText, lineColour } from "@/lib/services/workshop";
import { jobRelease } from "@/lib/services/billing";
import { creditReleaseAction } from "@/app/actions-billing";
import { sendExtraWorkAction } from "@/app/actions-quote";
import { assignAction, assignLinesAction, correctClockAction, partRequestAction, qcAction, deliverAction, closeExtraWorkAction } from "@/app/actions-ops";
import { ExtraWorkButton } from "@/components/ExtraWorkButton";
import { SignaturePad } from "@/components/SignaturePad";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Status, dt, label, custName, ItemLink, SignedName } from "@/components/ui";
import { Popup } from "@/components/Popup";
import { BulkSet } from "@/components/BulkSet";
import type { QuickSpec } from "@/lib/services/quick-add";
import { QuickAdd } from "./QuickAdd";
import type { TechnicianGap } from "@/lib/services/technicians";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ACTIVE = ["approved", "awaiting_parts", "in_progress", "quality_check"];
const KIND: Record<string, string> = { clock_in: "Clock in", pause: "Pause", resume: "Resume", clock_out: "Clock out" };
const local = (v: string | Date) => new Date(new Date(v).getTime() + 4 * 3600_000).toISOString().slice(0, 16);

/** Workshop floor on the job card: who works on what, clocked time, part requests, quality check and delivery. */
export async function WorkshopPanel({ ctx, job, lines, m, back, quick, canAddUsers }: { ctx: Ctx; job: Row; lines: Row[]; m: { technicians: Row[]; bays: Row[]; items: Row[]; services?: Row[]; lookups?: Row[]; techGaps?: TechnicianGap[] }; back: string; quick?: { items?: QuickSpec | null; services?: QuickSpec | null }; canAddUsers?: boolean }) {
  const w = await jobWorkshop(ctx, job.id);
  const rel = !w.delivery && can(ctx, "jobs", "view", job.branch_id) && (job.status === "ready" || (job.status === "invoiced" && !job.delivered_at)) ? await jobRelease(ctx, job.id) : null;
  const b = job.branch_id;
  const lateNoReason = job.status === "quality_check" && !job.delay_reason && !!job.promised_at && new Date(job.promised_at) < new Date();
  const active = ACTIVE.includes(job.status);
  // A technician is on the job: chosen on a line (assignment or the line's technician).
  const techOn = w.assignments.length > 0 || lines.some((l) => !l.removed && !!l.technician_id);
  const canDecide = can(ctx, "jobs", "edit", b) && job.status !== "cancelled";
  const undecidedN = w.requests.filter((r) => ["open", "needs_quote"].includes(r.status) && PR_UNDECIDED.includes(r.stage)).length;
  const labour = lines.filter((l) => l.line_type === "labour" || l.line_type === "outside").filter((l) => l.approval_status === "approved");
  return (
    <>
      {/* Technicians are picked in the Job lines table (UAT, 2 Dec); the clock events stay here. */}
      {/* UAT, 3 Dec: one time for the whole job, per technician; lines clocked together are counted once. */}
      {w.byTech.length > 0 && <div className="card" id="jobtime"><h2>Time on this job</h2>
        <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className={`pill ${lineColour(w.totalMinutes, w.stdHours, w.amber)}`}>{minutesText(w.totalMinutes)}</span><span className="muted small">of {w.stdHours ? `${w.stdHours} h standard` : "no standard time"}</span>
          {w.byTech.length > 1 && <span className="small">{w.byTech.map((t) => `${t.name} ${minutesText(t.minutes)}`).join(" · ")}</span>}
          {w.byTech.length === 1 && <span className="small">{w.byTech[0].name}</span>}
        </div></div>}
      {w.events.length > 0 && <details className="card" id="workshop"><summary><h2>Clock events <span className="small muted">({w.events.length})</span></h2></summary>
          <table><thead><tr><th>Technician</th><th>Event</th><th>Time</th><th>Reason</th>{w.canSupervise && <th>Correct</th>}</tr></thead><tbody>
            {w.events.map((e) => <tr key={e.id}><td>{e.technician_name}</td><td>{KIND[e.kind] ?? e.kind}</td>
              <td className="small">{dt(e.at)}{e.corrected && <div className="muted">corrected from {dt(e.original_at)}: {e.correction_reason}</div>}</td><td className="small">{label(e.reason)}</td>
              {w.canSupervise && <td>{e.technician_id !== ctx.userId ? <form action={correctClockAction} className="row">
                <input type="hidden" name="event_id" value={e.id} /><input type="hidden" name="$back" value={back} />
                <input type="datetime-local" name="at" defaultValue={local(e.at)} required aria-label="Corrected time" /><input name="reason" placeholder="Reason" required /><button className="btn ghost sm shrink">Correct</button></form> : <span className="small muted">Your own</span>}</td>}
            </tr>)}
          </tbody></table></details>}

      {/* Extra work comes after a technician is on the job (UAT, 3 Dec): reported from their screen, or by the advisor when they call. */}
      {(w.extra.length > 0 || (active && techOn)) && <div className="card" id="extra"><h2>Extra work found</h2>
        {w.extra.map((x) => (
          <div key={x.id} className="small" style={{ padding: "6px 0", borderBottom: "1px solid var(--line, #eee)" }}>
            <b>{x.description}</b> · {x.reported_name} <span className="muted">{dt(x.reported_at)}</span>{x.line_description && <span className="muted"> · while doing {x.line_description}</span>}
            {" "}{x.status === "open" ? <span className="pill amber">To quote</span> : x.status === "quoted" ? <span className="pill green">Quoted</span> : <span className="pill">Not needed</span>}
            {x.note && <div className="muted">{x.note}</div>}
            {x.status !== "open" && <div className="muted">{x.handled_name}, {dt(x.handled_at)}{x.handled_note ? `: ${x.handled_note}` : ""}</div>}
            {x.status === "open" && can(ctx, "jobs", "edit", b) && (
              // Two choices only (UAT, 2 Dec: Add labour / Add part / Mark as quoted confused testers).
              <div className="row" style={{ marginTop: 4, alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {!["ready", "delivered", "invoiced", "closed", "cancelled"].includes(job.status) && (
                  <Popup id={`send-extra-${x.id}`} title={`Send to customer: ${x.description}`} label="Send to customer" className="btn green sm shrink">
                    <form action={sendExtraWorkAction}>
                      <input type="hidden" name="job_id" value={job.id} /><input type="hidden" name="enquiry_id" value={job.enquiry_id} /><input type="hidden" name="report_id" value={x.id} />
                      <input type="hidden" name="request_key" value={crypto.randomUUID()} /><input type="hidden" name="$back" value={`${back}#extra`} />
                      <p className="small muted">Pick the work or part for it. It goes on the job as waiting for the customer, and a revised quotation is made for you to send. The approved work carries on meanwhile.</p>
                      <div className="field"><label>Work or part</label><div className="picker"><select name="pick" required defaultValue="">
                        <option value="" disabled>Pick the work or part…</option>
                        <optgroup label="Labour and services">{(m.services ?? []).map((s) => <option key={s.id} value={`svc:${s.id}`}>{s.name_en} · {Number(s.standard_hours)} h</option>)}</optgroup>
                        <optgroup label="Parts and service items">{m.items.map((i) => <option key={i.id} value={`item:${i.id}`}>{i.part_no} · {i.description}{i.brand ? ` · ${i.brand}` : ""}{stockText(i)}</option>)}</optgroup>
                        <optgroup label="Other"><option value="outside">Outside work</option></optgroup>
                      </select>
                      {/* A part or service not on the list is added here (line check, 3 Dec). */}
                      {quick?.services && <QuickAdd spec={quick.services} target="pick" prefix="svc:" label="+ New service" />}
                      {quick?.items && <QuickAdd spec={quick.items} target="pick" prefix="item:" label="+ New part" />}</div></div>
                      <div className="row">
                        <div className="field"><label>Description (for outside work)</label><input name="description" defaultValue={x.description} /></div>
                        <div className="field"><label>Qty or hours</label><input name="qty" inputMode="decimal" placeholder="1 or std h" /></div>
                        <div className="field"><label>Price AED (outside work, or to change it)</label><input name="unit_price" inputMode="decimal" /></div>
                      </div>
                      <button className="btn green">Add and make the revised quotation</button>
                    </form>
                  </Popup>
                )}
                <Popup id={`no-extra-${x.id}`} title={`Not needed: ${x.description}`} label="Not needed" className="btn ghost sm shrink">
                  <form action={closeExtraWorkAction}><input type="hidden" name="report_id" value={x.id} /><input type="hidden" name="status" value="dismissed" /><input type="hidden" name="$back" value={`${back}#extra`} />
                    <div className="field"><label>Why it is not needed</label><input name="handled_note" required /></div>
                    <button className="btn">Close the report</button></form>
                </Popup>
              </div>
            )}
          </div>
        ))}
        {!w.extra.length && <p className="muted small">Nothing reported. A technician who finds more work on the car presses Found extra work; the advisor is alerted to quote it.</p>}
        {active && techOn && <div className="popbtns"><ExtraWorkButton id="extra-work" jobId={job.id} back={`${back}#extra`} lines={labour.map((l) => ({ id: l.id, description: l.description }))} /></div>}
        <p className="small muted">A report adds nothing to the job: the work is done only after it is added under Job lines and the customer approves the revised quotation.</p>
      </div>}

      {/* Part requests and the quality check show only when there is something in them (UAT, 2 Dec: empty boxes). */}
      {(w.requests.length > 0 || (active && techOn)) && <div className={w.requests.length ? "card" : "popbtns"} id="part-requests">{w.requests.length > 0 && <h2>Part requests</h2>}
          {w.requests.map((r) => { const st = PR_STAGE[r.stage] ?? PR_STAGE.to_quote; const undecided = PR_UNDECIDED.includes(r.stage) && ["open", "needs_quote"].includes(r.status); return (
            <div key={r.id} className="small" style={{ padding: "6px 0", borderBottom: "1px solid var(--line, #eee)" }}><b>{r.part_no ? <ItemLink id={r.item_id} ok={can(ctx, "stock", "view")}>{`${r.part_no} · ${r.item_desc ?? ""}`}</ItemLink> : r.description}</b> × {Number(r.qty)} · asked by {r.requested_name} <span className="muted">{dt(r.requested_at)}</span>{r.note && <> · {r.note}</>}
              <div><span className={`pill ${st.tone}`}>{undecided || r.status === "follow_up" ? "Next: " : ""}{undecided && !active ? "Not quoted. Decide it before the car is handed over" : st.advisor}</span>{r.stage === "to_quote" && active && <> <a href="#new-line">Add it</a></>}
                {r.status === "follow_up" && <span className="muted"> · owner {r.follow_up_name ?? "-"}, since {dt(r.follow_up_at)}{r.outcome_note ? ` · ${r.outcome_note}` : ""}</span>}
                {["not_needed", "issued", "cancelled"].includes(r.status) && (r.closed_name || r.outcome_note) && <span className="muted"> · {[r.closed_name, r.closed_at && dt(r.closed_at), r.outcome_note].filter(Boolean).join(" · ")}</span>}</div>
              {canDecide && ((undecided && (r.stage !== "to_issue" || !active)) || r.status === "follow_up") && <PartRequestOutcome id={r.id} status={r.status} back={`${back}#part-requests`} />}</div>); })}
          {canDecide && undecidedN > 0 && !active && <p className="small" style={{ color: "var(--late)" }}>Decide {undecidedN === 1 ? "this request" : "these requests"} before the car is handed over, so nothing is left in the store queue.</p>}
          {active && techOn && <div className="popbtns"><Popup id="part-request" title="Ask the store for a part" label="Request a part" className="btn ghost sm">
            <form action={partRequestAction}>
              <input type="hidden" name="job_id" value={job.id} /><input type="hidden" name="$back" value={back} />
              <p className="small muted">For a part the customer already approved on this job. A new part has to be added under Job lines with + Add part and approved by the customer before the store gives it out.</p>
              <ScanBox />
              {/* No "+ New part" here: that form asks for the list price, VAT and stock settings, which are not the technician's job (UAT).
                  A part not in the list is described in words; the advisor or store adds it to the part list and the quotation. */}
              <div className="field"><label>Part</label><select name="item_id" defaultValue=""><option value="">Part not in the list (describe it)</option>{m.items.map((i) => <option key={i.id} value={i.id} data-codes={i.codes}>{i.part_no} · {i.description}{i.brand ? ` · ${i.brand}` : ""}{stockText(i)}</option>)}</select></div>
              <div className="row"><div className="field"><label>Quantity</label><input name="qty" defaultValue="1" inputMode="decimal" /></div>
                <div className="field"><label>Part needed (if not in the list)</label><input name="description" placeholder="For example: rear wiper blade, 16 inch" /></div></div>
              <div className="field"><label>Note</label><input name="note" /></div>
              <button className="btn green">Send the request</button>
            </form>
          </Popup></div>}
        </div>}
        {(job.status === "quality_check" || w.qc.some((q) => q.result !== "pass")) && <div className="card" id="qc"><h2>Quality check</h2>
          {/* UAT, 7 Dec (HQ-0015): every check is kept as history, newest first; only the latest one counts. */}
          {w.qc.length > 1 && <p className="small muted" data-testid="qc-history-note">Checked {w.qc.length} times. Only the latest check counts{w.qc[0].result === "pass" ? ": it passed, so the earlier failure was fixed and checked again." : ": it failed, so the job went back to the workshop."}</p>}
          {w.qc.map((q, i) => <div key={q.id} className="small" data-testid={i === 0 ? "qc-latest" : "qc-earlier"}>{w.qc.length > 1 && <b>{i === 0 ? "Latest check (counts): " : "Earlier check: "}</b>}<Status s={q.result === "pass" ? "passed" : "failed"} /> {q.full_name} <span className="muted">{dt(q.checked_at)}</span>
            {(q.items as Row[]).filter((i) => i.result === "failed").map((i) => <div key={i.code} className="muted">✗ {i.label}: {i.note}</div>)}{q.note && <div className="muted">{q.note}</div>}</div>)}
          {job.status === "quality_check" && w.canSupervise ? (
            <div className="popbtns"><Popup id="qc-form" wide title="Quality check" label="Record the quality check" className="btn green">
            <form action={qcAction}>
              <input type="hidden" name="job_id" value={job.id} />
              {/* Client, 5 Dec: set every check at once, then change only the ones that differ. */}
              {w.qcList.length > 1 && <BulkSet kind="select" prefix="qc[" testId="bulk-qc" title="Mark every check:" buttons={[{ label: "All done", value: "done" }, { label: "All N/A", value: "na" }]} />}
              <table><tbody>{w.qcList.map((i) => <tr key={i.code}><td>{i.name_en}</td><td>
                <select name={`qc[${i.code}]`} defaultValue="" required aria-label={i.name_en}><option value="" disabled>Choose</option><option value="done">Done</option><option value="na">N/A</option><option value="failed">Failed</option></select></td>
                <td><input name={`qcnote[${i.code}]`} placeholder="What failed" /></td></tr>)}</tbody></table>
              {lateNoReason && <div className="field"><label>Delay reason (the job is past its promised time)</label>
                <select name="delay_reason" defaultValue=""><option value="">Choose a reason (needed for a pass)</option>{(m.lookups ?? []).filter((l) => l.list === "delay_reason").map((r) => <option key={r.code}>{r.name_en}</option>)}</select></div>}
              <div className="row"><input name="note" placeholder="Note" /><button className="btn green sm shrink">Record check</button></div>
            </form>
            </Popup></div>
          ) : job.status === "quality_check" ? <p className="small muted">Waiting for the supervisor's check.</p>
            : null}
        </div>}

      {(job.status === "ready" || (job.status === "invoiced" && !job.delivered_at) || w.delivery) && <div className="card" id="delivery"><h2>Delivery</h2>
        {!w.delivery && rel && (
          <div className={`flash ${rel.basis ? "ok" : "warn"}`} style={{ marginBottom: 10 }}>
            {rel.basis === "paid" && "Nothing is owed. The car can be handed over."}
            {rel.basis === "credit_terms" && <>The customer is on credit terms within the limit{rel.canSeePrices && <> (AED {rel.balance} to be invoiced or open)</>}. The car can be handed over.</>}
            {rel.basis === "credit_release" && <>Released on credit by {rel.release?.full_name}: {rel.release?.reason}.</>}
            {!rel.basis && <>
              <b>{rel.canSeePrices ? `AED ${rel.balance} is still owed.` : "Money is still owed on this job."}</b> Invoice the job and take payment{rel.creditTerms ? " (the customer's credit limit is used up)" : ""}, or a manager can release the car on credit.
              {rel.canRelease && (
                <form action={creditReleaseAction} className="row" style={{ marginTop: 8 }}>
                  <input type="hidden" name="job_id" value={job.id} />
                  <input name="reason" placeholder="Why the car may leave unpaid" required aria-label="Release reason" />
                  <ConfirmButton className="btn amber sm shrink" message="Release this car with money owing? This is recorded under your name.">Release on credit</ConfirmButton>
                </form>)}
            </>}
          </div>)}
        {w.delivery ? <div className="small">
          Delivered {dt(w.delivery.delivered_at)} by {w.delivery.full_name} to <b>{/* Client, 7 Dec: when the customer took the car, their name opens the profile. */}
            <SignedName name={w.delivery.received_by_name} c={job} ok={can(ctx, "customers", "view")} /></b> · odometer out {Number(w.delivery.odometer_out).toLocaleString()} km · old parts {w.delivery.old_parts}
          {w.delivery.release_basis && <div>Released because: {w.delivery.release_basis === "paid" ? "paid in full" : w.delivery.release_basis === "credit_terms" ? "customer on credit terms" : "released on credit by a manager"}{Number(w.delivery.balance_at_release) > 0 && can(ctx, "invoices", "view", b) && <> · AED {Number(w.delivery.balance_at_release).toFixed(2)} owed at hand-over</>}</div>}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {w.delivery.signature && <div><img src={w.delivery.signature} alt="Customer signature" style={{ maxWidth: 240, border: "1px solid #ddd", marginTop: 6 }} /></div>}
        </div> : can(ctx, "jobs", "edit", b) && rel?.basis ? (
          <form action={deliverAction}>
            <input type="hidden" name="job_id" value={job.id} />
            <div className="grid2">
              <div>{w.deliveryList.length > 1 && <BulkSet kind="check" prefix="chk_" testId="bulk-delivery" title="Hand-over checks:" buttons={[{ label: "Tick all", value: "on" }, { label: "Clear", value: "off" }]} />}
                {w.deliveryList.map((i) => <label key={i.code} className="check"><input type="checkbox" name={`chk_${i.code}`} required /> {i.name_en}</label>)}
                <div className="field"><label>Old parts</label><select name="old_parts" required defaultValue=""><option value="" disabled>Choose</option><option value="returned">Returned to the customer</option><option value="disposed">Disposed</option><option value="none">No old parts</option></select></div>
                <div className="field"><label>Odometer out (km)</label><input name="odometer_out" inputMode="numeric" required defaultValue={job.odometer_in ?? ""} /></div>
                <div className="field"><label>Received by</label><input name="received_by_name" required defaultValue={job.customer_type ? custName(job) : ""} list={w.drivers.length ? "approved-drivers" : undefined} />
                  {w.drivers.length > 0 && <><datalist id="approved-drivers">{w.drivers.map((d) => <option key={d.name} value={d.name}>{d.mobile ?? ""}</option>)}</datalist>
                    <div className="small muted">Approved drivers: {w.drivers.map((d) => d.name).join(", ")}</div></>}</div></div>
              <div><label className="small">Customer signature</label><SignaturePad /></div>
            </div>
            <ConfirmButton className="btn green" message="Hand the car over to the customer now?">Deliver the car</ConfirmButton>
          </form>
        ) : <p className="small muted">{rel?.basis ? "Ready for delivery." : "Delivery opens once the job is paid or released."}</p>}
      </div>}
    </>
  );
}

/**
 * The technician column of the Job lines (UAT, 2 Dec: no separate "assign technicians" card): who works on the line,
 * their clock, clocked against standard time, and Choose / Change technicians (several allowed). Parts first: a line
 * gets nobody before the approved parts are issued.
 */
export async function jobTechCells({ ctx, job, lines, m, back, canAddUsers }: { ctx: Ctx; job: Row; lines: Row[]; m: { technicians: Row[]; bays: Row[]; techGaps?: TechnicianGap[] }; back: string; canAddUsers: boolean }) {
  const w = await jobWorkshop(ctx, job.id);
  const active = ACTIVE.includes(job.status);
  const canAssign = active && (w.canSupervise || can(ctx, "jobs", "edit", job.branch_id));
  const gaps = (m.techGaps ?? []).filter((g) => !m.technicians.length || !g.foreman);
  const assigned = (lineId: string) => w.assignments.filter((a) => a.job_line_id === lineId);
  // The technician is chosen once the job card is saved (the car is checked in) and its approved parts are issued (UAT, 2 Dec).
  const saved = !!job.checked_in_at;
  const partsMissing = active
    ? lines.filter((l) => !l.removed && l.approval_status === "approved" && l.item_id && l.item_type !== "service" && Number(l.issued_qty ?? 0) < Number(l.qty)) : [];
  const out: Record<string, React.ReactNode> = {};
  for (const l of lines.filter((x) => (x.line_type === "labour" || x.line_type === "outside") && x.approval_status === "approved")) {
    const t = w.byLine[l.id];
    const mine = assigned(l.id);
    const has = mine.length > 0 || !!l.technician_id;
    out[l.id] = (
      <div className="techcell">
        {mine.length ? mine.map((a) => <div key={a.technician_id}>{a.full_name} {t?.techs[a.technician_id]
          ? <>{t.techs[a.technician_id].state && <Status s={t.techs[a.technician_id].state} />}</>
          : <span className="pill grey">Not clocked in yet</span>}</div>)
          : l.technician_name ? <div>{l.technician_name}</div> : null}
        {has && l.standard_hours && <div className="muted">std {Number(l.standard_hours)} h</div>}
        {canAssign && (!saved && !has
          ? <span className="muted">After the job card is saved</span>
          : partsMissing.length > 0 && !has
          ? <span className="muted">After the parts are issued: {partsMissing.map((x) => x.description).join(", ")}</span>
          : <Popup id={`assign-${l.id}`} title={`Technicians: ${l.description}`} label={has ? "Change" : "Choose technician"} className={has ? "linkbtn" : "btn sm"}>
            <form action={assignAction}>
              <input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="$back" value={back} />
              <p className="small muted">Tick everyone who works on this line. Their clocked time is kept per technician. Each one sees the work in their bell and on My jobs; the clock starts when they tap Clock in.</p>
              {m.technicians.map((tech) => <label key={tech.id} className="check"><input type="checkbox" name="technician_id" value={tech.id} defaultChecked={mine.some((a) => a.technician_id === tech.id) || (!mine.length && l.technician_id === tech.id)} /> {tech.full_name}{tech.skills && <span className="small muted"> · {tech.skills}</span>}</label>)}
              {!m.technicians.length && <div className="flash warn">{job.branch_name ?? "This branch"} has no technicians set up yet, so there is nobody to choose. {canAddUsers ? <>Add them under <a href="/admin/users">Admin, Users</a> with the role Technician at this branch.</> : "Ask the administrator to add the branch's technicians."}</div>}
              {gaps.length > 0 && <div className={m.technicians.length ? "small muted" : "flash warn"} data-testid="tech-gaps">{m.technicians.length ? "Not in this list:" : "Why nobody is listed:"}
                <ul style={{ margin: "4px 0 0 18px" }}>{gaps.map((g) => <li key={g.userId ?? g.employeeId ?? g.name}><b>{g.name}</b> {g.reason}</li>)}</ul></div>}
              <div className="row" style={{ marginTop: 8 }}><div className="field"><label>Bay</label><select name="bay_id" defaultValue={job.bay_id ?? ""}><option value="">No bay</option>{m.bays.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></div><button className="btn green shrink">Save technicians</button></div>
            </form>
          </Popup>)}
      </div>
    );
  }
  return out;
}

/**
 * UAT, 3 Dec: assign technicians to the whole job, or to the ticked work lines, in one go. Opens from the next step.
 * Lines with nobody yet are ticked; a line already assigned is ticked only when the whole job is unassigned.
 */
export function BulkAssign({ job, lines, m, back, unassignedIds }: { job: Row; lines: Row[]; m: { technicians: Row[]; bays: Row[] }; back: string; unassignedIds: string[] }) {
  const work = lines.filter((l) => !l.removed && l.approval_status === "approved" && (l.line_type === "labour" || l.line_type === "outside"));
  return (
    <Popup id="assign-all" title="Assign technicians" label={work.length > 1 ? "Assign technicians (whole job)" : "Assign technician"} className="btn green" wide>
      <form action={assignLinesAction}>
        <input type="hidden" name="job_id" value={job.id} /><input type="hidden" name="$back" value={back} />
        {work.length > 1 && <><h4 style={{ margin: "0 0 4px" }}>Work lines</h4>
          <p className="small muted" style={{ marginTop: 0 }}>Every line without a technician is ticked: leave them all for the whole job, or untick the ones someone else does.</p>
          <BulkSet kind="check" name="line_id" testId="bulk-assign-lines" title="Work lines:" buttons={[{ label: "Select all", value: "on" }, { label: "Clear", value: "off" }]} /></>}
        {work.map((l) => <label key={l.id} className="check" style={work.length === 1 ? { display: "none" } : undefined}>
          <input type="checkbox" name="line_id" value={l.id} defaultChecked={work.length === 1 || unassignedIds.includes(l.id)} /> {l.line_no}. {l.description}
          {l.technician_name && <span className="small muted"> · now {l.technician_name}</span>}</label>)}
        <h4 style={{ margin: "10px 0 4px" }}>Technicians</h4>
        {m.technicians.map((t) => <label key={t.id} className="check"><input type="checkbox" name="technician_id" value={t.id} /> {t.full_name}{t.skills && <span className="small muted"> · {t.skills}</span>}</label>)}
        {!m.technicians.length && <div className="flash warn">This branch has no technicians set up yet.</div>}
        <p className="small muted">Each technician sees the work on My jobs; the clock starts when they tap Clock in. To give lines to different people, assign one group, then the rest.</p>
        <div className="row" style={{ marginTop: 8 }}><div className="field"><label>Bay</label><select name="bay_id" defaultValue={job.bay_id ?? ""}><option value="">No bay</option>{m.bays.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></div>
          <button className="btn green shrink">Assign</button></div>
      </form>
    </Popup>
  );
}
