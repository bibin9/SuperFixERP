import { summaryOf } from "@/lib/services/quote-flow";
import { KeepAbove } from "@/components/KeepAbove";
import { RecordHistory } from "@/components/RecordHistory";
import { docHistory } from "@/lib/services/history";
import { requireCtx } from "@/lib/session";
import { getEnquiry } from "@/lib/services/enquiries";
import { listCustomers } from "@/lib/services/customers";
import { masters } from "@/lib/services/masters";
import { messagesFor } from "@/lib/services/messaging";
import { can, canAnywhere, canSee, fieldLevel } from "@/lib/access";
import { updateEnquiryAction, lostEnquiryAction, whatsappAction } from "@/app/actions";
import { Flash, Link, LinkedText, Money, PageHead, Status, EnquiryStatus, custName, plate, dt, label, CustLink } from "@/components/ui";
import { createQuotationAction } from "@/app/actions-quote";
import { complaintList } from "@/lib/services/bundles";
import { ComplaintPicker } from "@/components/ComplaintPicker";
import { ManualMessage } from "@/components/ManualMessage";
import { BookingCard } from "@/components/BookingCard";
import { RunForm, RunsTable } from "@/components/RunsPanel";
import { bookAction, closeBookingAction } from "@/app/actions-front";
import { bookingOptions } from "@/lib/services/bookings";
import { runOptions, runsFor, canEditRuns } from "@/lib/services/runs";
import { quoteStep } from "@/lib/next-step";
import { Popup } from "@/components/Popup";
import { CancelDoc } from "@/components/CancelDoc";
import { withTx } from "@/lib/db";
import { QuickAdd } from "@/components/QuickAdd";
import { quickSpec, canQuickAdd } from "@/lib/services/quick-add";

const STATUS_WORD: Record<string, string> = { approved: "waiting to start", awaiting_parts: "waiting for parts", in_progress: "work in progress", quality_check: "in quality check", ready: "ready" };
// The enquiry ends when the quotation is created (UAT walkthrough, 2 Dec); the quotation screen takes it from there.
const STEPS: [string, string[]][] = [
  ["Enquiry", ["open", "booked"]], ["Quotation created", ["quoted", "approved"]], ["Job card created", ["converted"]],
];

export default async function EnquiryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { enquiry: e, vehicles, lines, quotations, quotationLines, approvals, canSeePrices } = await getEnquiry(ctx, id);
  const [m, complaints] = await Promise.all([masters(ctx), complaintList(ctx)]);
  const car = vehicles.find((v: { id: string }) => v.id === e.vehicle_id) ?? null;
  const b = e.branch_id;
  const back = `/enquiries/${id}`;
  const open = ["open", "booked", "quoted", "approved"].includes(e.status);
  const canEditEnq = can(ctx, "customers", "edit", b) && open;
  const canQuote = can(ctx, "jobs", "edit", b);
  const customers = !e.customer_id && canEditEnq ? await listCustomers(ctx) : [];
  const lost = m.lookups.filter((l) => l.list === "lost_reason");
  const stepAt = STEPS.findIndex(([, s]) => s.includes(e.status));
  const q = quotations[0];
  const msgs = e.customer_id && e.vehicle_id ? await messagesFor(ctx, { enquiryId: id }) : [];
  const bk = await bookingOptions(ctx, b);
  const labourHours = lines.filter((l) => l.line_type === "labour" && l.approval_status !== "declined").reduce((a, l) => a + Number(l.qty), 0);
  const runs = await runsFor(ctx, { enquiryId: id });
  const runEdit = canEditRuns(ctx, b);
  const drivers = runEdit ? (await runOptions(ctx, b)).drivers : [];
  const showBooking = open || e.booking_status;
  // The car is already in the workshop on another job card: the advisor should add the work there as extra work.
  const openJobs: { id: string; doc_no: string; status: string }[] = e.vehicle_id && open ? await withTx(ctx, async (c) => (await c.query(
    `SELECT id, doc_no, status FROM job_card WHERE vehicle_id = $1 AND status IN ('approved','awaiting_parts','in_progress','quality_check','ready') ORDER BY created_at`, [e.vehicle_id])).rows) : [];
  const quick = canEditEnq
    ? { customer: !e.customer_id ? await quickSpec(ctx, "customer") : null, vehicle: await quickSpec(ctx, "vehicle") }
    : { customer: null, vehicle: null };
  return (
    <>
      <PageHead title={`Enquiry ${e.doc_no}`} sub={<>{e.customer_id ? <CustLink id={e.customer_id} ok={can(ctx, "customers", "view")}>{custName(e)}</CustLink> : `${e.contact_name ?? ""} ${e.contact_mobile ?? ""}`}{`${e.vehicle_id ? ` · ${plate(e)} · ${e.make} ${e.model}` : ""} · ${e.branch_name}`}</>}>
        <EnquiryStatus s={e.status} />
        {e.vehicle_id && <Link className="btn ghost sm" href={`/vehicles/${e.vehicle_id}`}>Vehicle page</Link>}
        {e.converted_job_id && <Link className="btn" href={`/jobs/${e.converted_job_id}`}>Open job card {e.job_no}</Link>}
        {open && canEditEnq && <details className="moreacts"><summary className="btn ghost sm">More actions</summary><div className="moremenu"><CancelDoc id="cancel-enquiry" label="Cancel enquiry" title={`Cancel enquiry ${e.doc_no}`} action={lostEnquiryAction}
          fields={{ id, $back: back }} reasons={lost} button="Cancel the enquiry" confirm="Cancel this enquiry? Its open quotation is withdrawn."
          note={q && q.status !== "draft" ? <LinkedText text={`The quotation ${q.doc_no} is withdrawn with it. The enquiry stays on record as cancelled.`} links={{ [q.doc_no]: `/quotations/${q.id}` }} /> : "Nothing was sent to the customer yet, so this simply discards it. It stays on record as cancelled."} /></div></details>}
      </PageHead>
      <Flash sp={sp} />
      {openJobs.length > 0 && <div className="flash warn">This car is already in the workshop on job card {openJobs.map((j, i) => <span key={j.id}>{i ? ", " : ""}<Link href={`/jobs/${j.id}`}>{j.doc_no}</Link> ({STATUS_WORD[j.status] ?? j.status})</span>)}. If the customer wants more work on it, open that job card and add it there as extra work instead of making a second job card.</div>}
      <ManualMessage ctx={ctx} id={sp.msg} back={`${back}?msg=${sp.msg ?? ""}`} />
      {(() => {
        // One clear next step for where the enquiry is; the rest of the page is folded or below.
        const pending = lines.filter((l: { removed?: boolean; approval_status?: string }) => !l.removed && l.approval_status === "pending") as { id: string; description: string }[];
        const step = quoteStep({ q, quoteLines: quotationLines, pending, approvals, canEdit: canQuote, canApprove: canAnywhere(ctx, "approvals", "view"), isJob: false, canSave: true });
        const go = (href: string, text: string) => <Link className="btn green" href={href}>{text}</Link>;
        let title = "", hint = "", action: React.ReactNode = null, who = "";
        if (e.status === "lost") { title = "This enquiry was cancelled"; hint = `Reason: ${e.lost_reason ?? ""}`; }
        else if (e.status === "converted") { title = "Job card created"; hint = "The work continues on the job card."; action = go(`/jobs/${e.converted_job_id}`, `Open job card ${e.job_no}`); }
        else if (!e.customer_id || !e.vehicle_id) { title = "Pick the customer and the car"; hint = "Needed before any work can be quoted."; action = canEditEnq ? <a className="btn green" href="#details-form">Fill in customer and car</a> : null; }
        else if (!q) {
          title = "Create the quotation"; hint = "The enquiry is complete. Create the quotation to price the work; the customer's request goes with it.";
          if (canQuote && open) action = <form action={createQuotationAction}><input type="hidden" name="enquiry_id" value={id} /><button className="btn green">Create quotation</button></form>;
          else who = "A branch user creates the quotation.";
        }
        else {
          title = "Quotation created";
          hint = e.status === "approved"
            ? `The customer approved ${q.doc_no}. Create the job card from the quotation.`
            : `Next on ${q.doc_no}: ${(step?.title ?? "finish the quotation").toLowerCase()}. The work is priced, sent and answered on the quotation.`;
          action = <Link className="btn green" href={`/quotations/${q.id}${e.status === "approved" ? "#create-job" : ""}`}>{e.status === "approved" ? "Create job card" : `Open quotation ${q.doc_no}`}</Link>;
        }
        return (
          <>
          <div className="card nextstep">
            <div className="steps" aria-label="Enquiry stages">{STEPS.map(([n], i) => <span key={n} className={e.status === "lost" ? "" : i < stepAt ? "done" : i === stepAt ? "on" : ""}>{i < stepAt && e.status !== "lost" ? "✓ " : ""}{n}</span>)}{e.status === "lost" && <span className="on">Cancelled</span>}</div>
            <div><div className="small muted">Next step</div><h2 style={{ margin: "2px 0" }}>{title}</h2>{hint && <div className="small muted"><LinkedText text={hint} links={q ? { [q.doc_no]: `/quotations/${q.id}` } : null} /></div>}{who && <div className="small"><b>Who does this:</b> {who}</div>}</div>
          </div>
          {/* The button for the next step is at the bottom of the page (UAT, 2 Dec). */}
          <div className="card nextstep nextact">
            <KeepAbove /><div className="nextrow">
              {/* Codex UAT, 3 Dec: the heading is shown once, at the top; the floating bar carries only the button. */}<span className="vh">Next step: {title}</span>
              <div className="shrink">{action}</div>
            </div>

          </div>
          </>
        );
      })()}

      <div className="card" id="details">
          <div className="row" style={{ alignItems: "center" }}><h2 style={{ margin: 0 }}>Customer, car and check-in</h2>
            {canEditEnq && <div className="shrink"><Popup id="details-form" wide title="Customer, car and check-in" label={!e.customer_id || !e.vehicle_id ? "Fill in customer and car" : "Edit"} className={!e.customer_id || !e.vehicle_id ? "btn sm" : "btn ghost sm"}>
            <form action={updateEnquiryAction}>
              <input type="hidden" name="id" value={id} />
              {!e.customer_id && <div className="field"><label>Customer</label><div className="picker"><select name="customer_id"><option value="">Pick the customer</option>{customers.map((c) => <option key={c.id} value={c.id}>{custName(c)} · {c.mobile}</option>)}</select>
                {quick.customer && <QuickAdd spec={quick.customer} target="customer_id" label="+ New customer" />}</div></div>}
              <div className="field"><label>Vehicle</label><div className="picker"><select name="vehicle_id" defaultValue={e.vehicle_id ?? ""}><option value="">Pick the vehicle</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{plate(v)} · {v.make} {v.model}</option>)}</select>
                {quick.vehicle && <QuickAdd spec={quick.vehicle} target="vehicle_id" label="+ New car" {...(e.customer_id ? { owner: e.customer_id } : { ownerFrom: "customer_id" })} />}</div>
                {!vehicles.length && <div className="small muted">{e.customer_id ? "This customer has no car yet: add it with + New car." : "Pick or add the customer first, then add the car."}</div>}</div>
              <div className="row">
                <div className="field"><label>Odometer (km){e.last_odometer ? `, last ${Number(e.last_odometer).toLocaleString()}` : ""}</label><input name="odometer_in" inputMode="numeric" defaultValue={e.odometer_in ?? ""} /></div>
                <div className="field"><label>Fuel (0 to 8)</label><input name="fuel_level" type="number" min={0} max={8} defaultValue={e.fuel_level ?? ""} /></div>
              </div>
              <div className="row">
                <div className="field"><label>Customer's concern</label><ComplaintPicker list={complaints} defaultValue={e.complaints ?? ""} canAdd={canQuickAdd(ctx, "complaints")} /></div>
                <div className="field"><label>Valuables</label><textarea name="valuables" defaultValue={e.valuables ?? ""} /></div>
              </div>
              <button className="btn green">Save</button>
            </form>
            </Popup></div>}
          </div>
          <div className="callout info" style={{ margin: "8px 0", display: "block" }} id="request"><div className="small muted">Customer request</div>
            {e.service_asked && e.service_asked !== summaryOf(e.complaints ?? "") && <div><b>{e.service_asked}</b></div>}
            {e.complaints && <div className="small" style={{ whiteSpace: "pre-wrap" }}><b>Complaints:</b> {e.complaints}</div>}
            {(e.deferred_concerns ?? []).length > 0 && <div className="small"><b>Not this visit (customer&apos;s choice):</b> {(e.deferred_concerns as string[]).map((d) => <span key={d} className="pill amber" style={{ marginRight: 6 }}>{d}</span>)}</div>}</div>
          <p className="small">Source {label(e.source)} · advisor {e.assigned_name ?? "—"} · follow up {dt(e.follow_up_at) || "—"}</p>
          <div className="small">Customer <b>{e.customer_id ? <CustLink id={e.customer_id} ok={can(ctx, "customers", "view")}>{custName(e)}</CustLink> : <span className="muted">not picked yet</span>}</b> · car <b>{car ? `${plate(car)} · ${car.make} ${car.model}` : <span className="muted">not picked yet</span>}</b></div>
          <div className="small">Odometer <b>{e.odometer_in?.toLocaleString() ?? "—"} km</b> · fuel <b>{e.fuel_level ?? "—"}/8</b>{e.valuables ? <> · <b>Valuables:</b> {e.valuables}</> : null} <span className="muted">(can be filled in later, when the car arrives)</span></div>
        </div>

      {showBooking && (
        <details className="card fold" open={!!e.booking_status || (e.source === "recovery" && !runs.length)}><summary><h2>Booking, pickup and drop-off{e.booking_status ? <> · <Status s={e.booking_status} /></> : runs.length ? ` · ${runs.length} run${runs.length > 1 ? "s" : ""}` : ""}</h2></summary>
        <div className="grid2">
        {showBooking && <BookingCard enquiryId={id} branchId={b} back={back} bays={bk.bays} techs={bk.techs} policy={bk.policy} canEdit={canEditEnq}
          action={bookAction} closeAction={closeBookingAction} defaultHours={String(labourHours || "")}
          booking={{ status: e.booking_status, when: e.booked_for_local, bayId: e.booking_bay_id, techId: e.booking_technician_id, hours: e.booking_hours,
            bayCode: e.booking_bay_code, techName: e.booking_technician_name, reason: e.booking_override_reason }} />}
        <div className="card" id="runs"><h2>Pickup, drop-off and recovery</h2>
          <RunsTable rows={runs} back={`${back}#runs`} canEdit={runEdit} prices={canSeePrices} showRef={false} />
          {runEdit && open && (
            <div className="popbtns"><Popup id="schedule-run" wide title="Schedule a pickup, drop-off or recovery" label="Schedule a run" className="btn sm ghost">
              <RunForm back={`${back}#runs`} drivers={drivers} enquiryId={id} canCharge={canSee(ctx, "selling_price", b)}
                chargeTarget={e.customer_id && e.vehicle_id ? "quotation" : null} defaults={{ to: e.branch_name }} /></Popup></div>
          )}
        </div>
      </div>
        </details>
      )}
      {q && (
        <div className="card" id="quote"><div className="row" style={{ alignItems: "center" }}>
          <div><h2 style={{ margin: 0 }}>Quotation <Link href={`/quotations/${q.id}`}>{q.doc_no}</Link> <Status s={q.status} /></h2>
            <div className="small muted">{lines.length} line{lines.length === 1 ? "" : "s"}{canSeePrices && q.grand_total !== undefined && Number(q.grand_total) > 0 ? <> · quoted AED <Money v={q.grand_total} /> · approved AED <Money v={q.approved_total} /></> : null}{quotations.length > 1 ? ` · revision ${q.revision}` : ""}</div></div>
</div></div>
      )}

      <div className="grid2">
        <details className="card history no-print"><summary><h2>Approval history <span className="small muted">({approvals.length})</span></h2></summary>
          <table><tbody>{approvals.map((a) => <tr key={a.id}><td>{label(a.action)}</td><td>{a.step_name ?? ""}</td><td>{a.full_name}</td><td className="small muted">{dt(a.at)}</td><td className="small">{a.comment}</td></tr>)}</tbody></table>
          {!approvals.length && <p className="muted small">None.</p>}
        </details>
        <details className="card fold"><summary><h2>Customer messages <span className="small muted">({msgs.length})</span></h2></summary>
          {e.customer_id && e.vehicle_id && canEditEnq && (
            <form action={whatsappAction}><input type="hidden" name="enquiry_id" value={id} /><input type="hidden" name="$back" value={back} />
              <div className="row"><div className="field"><label>Message</label><select name="event"><option value="enquiry_reply">Reply to enquiry</option></select></div><button className="btn wa sm shrink">Prepare WhatsApp</button></div></form>
          )}
          <table><tbody>{msgs.map((x) => <tr key={x.id}><td>{x.event.replace(/_/g, " ")}</td><td><Status s={x.status} /></td><td className="small">{x.full_name}</td><td className="small muted">{dt(x.at)}</td></tr>)}</tbody></table>
          {!msgs.length && <p className="muted small">None yet. Messages are prepared here and sent by you; nothing is sent automatically.</p>}
        </details>
      </div>
      <RecordHistory rows={await docHistory(ctx, "enquiry", id)} />
    </>
  );
}
