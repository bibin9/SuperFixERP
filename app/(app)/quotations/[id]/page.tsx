import { PdfButton } from "@/components/PdfButton";
import { summaryOf } from "@/lib/services/quote-flow";
import { KeepAbove } from "@/components/KeepAbove";
import { headers } from "next/headers";
import { requireCtx } from "@/lib/session";
import { getEnquiry } from "@/lib/services/enquiries";
import { getQuotationView, requestsOf, complaintsWithWork } from "@/lib/services/quote-flow";
import { masters } from "@/lib/services/masters";
import { listBundles, rankForVehicle, complaintList, suggestedServices } from "@/lib/services/bundles";
import { quickSpec } from "@/lib/services/quick-add";
import { can, canAnywhere, fieldLevel } from "@/lib/access";
import { addSuggestedAction } from "@/app/actions";
import { createJobFromQuoteAction, addComplaintWorkAction, deferConcernAction, linkConcernAction } from "@/app/actions-quote";
import { WorkLines, QuotationPanel, SaveQuoteForm, needsSave, quoteIsCurrent } from "@/components/WorkPanel";
import { Flash, Link, LinkedText, Money, PageHead, Status, custName, plate, dt, CustLink, ItemLink } from "@/components/ui";
import { textLinks } from "@/lib/services/text-links";
import { ManualMessage } from "@/components/ManualMessage";
import { StepLinks } from "@/components/StepLinks";
import { Popup } from "@/components/Popup";
import { CancelDoc } from "@/components/CancelDoc";
import { lostEnquiryAction } from "@/app/actions";
import { quoteStep } from "@/lib/next-step";
import { D } from "@/lib/money";
import { itemTags, tagOf } from "@/lib/services/item-tags";
import { ItemTag } from "@/components/ItemTag";
import { BulkSet } from "@/components/BulkSet";

const STEPS = ["Draft", "Ready to send", "Sent", "Customer answered", "Job card created"];

/**
 * One quotation (UAT walkthrough, 2 Dec): the customer's request beside the proposed work, the lines edited in
 * place, send for approval, record the answer by line, then Create job card with only the approved work.
 */
export default async function QuotationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const view = await getQuotationView(ctx, id);
  const q = view.quote;
  const { enquiry: e, lines, quotations, quotationLines, approvals, canSeePrices } = await getEnquiry(ctx, q.enquiry_id);
  const [m0, bundles, complaints] = await Promise.all([masters(ctx), listBundles(ctx), complaintList(ctx)]);
  const b = e.branch_id;
  const back = `/quotations/${id}`;
  const converted = e.status === "converted";
  const open = view.isLatest && ["open", "booked", "quoted", "approved"].includes(e.status);
  const canQuote = can(ctx, "jobs", "edit", b);
  const car = { make: e.make, model: e.model, model_year: e.model_year };
  const m = { ...m0, bundles: rankForVehicle(bundles, car) };
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:3000"}`;
  const suggested = open ? suggestedServices(e.complaints, complaints).filter((s) => !lines.some((l: { service_id?: string }) => l.service_id === s.id)) : [];
  // Hidden for now at the client's request (UAT, 2 Dec): the quotation already opens with the complaints' standard work.
  const SHOW_COMPLAINT_PICKER = false;
  const withWork = SHOW_COMPLAINT_PICKER && open && canQuote ? await complaintsWithWork(ctx) : [];
  const tags = await itemTags(ctx, [...lines.map((l: { item_id?: string }) => l.item_id), ...quotationLines.map((l: { job_line_id?: string }) => l.job_line_id), ...view.lines.map((l: { job_line_id?: string }) => l.job_line_id)]);
  const quick = open && canQuote ? { items: await quickSpec(ctx, "items"), services: await quickSpec(ctx, "services") } : { items: null, services: null };
  const requests = requestsOf(e.service_asked, e.complaints);
  const deferred: string[] = e.deferred_concerns ?? [];
  const isDeferred = (r: string) => deferred.some((d) => d.toLowerCase() === r.toLowerCase());
  const uncovered = requestsOf(null, e.complaints).filter((r) => !isDeferred(r)).filter((r) => !lines.some((l: { removed?: boolean; for_request?: string | null }) => !l.removed && (l.for_request ?? "").toLowerCase() === r.toLowerCase()));
  // Lines the customer has not answered yet can be linked to a concern; unlinked ones first.
  const linkable = (lines as { id: string; line_no: number; description: string; removed?: boolean; approval_status: string; for_request?: string | null }[])
    .filter((l) => !l.removed && l.approval_status === "pending").sort((a, b) => Number(!!a.for_request) - Number(!!b.for_request) || a.line_no - b.line_no);
  const approvedLines = lines.filter((l) => l.approval_status === "approved");
  const shown = e.status === "lost" && q.status === "superseded" ? "cancelled" : q.shown as string;
  // The same status as the header (UAT, 3 Dec: the header said Ready to send while the steps said Draft).
  const stepAt = shown === "job_card_created" ? 4 : ["approved", "partly_approved", "declined"].includes(shown) ? 3 : shown === "sent" ? 2 : ["ready_to_send", "pending_internal_approval"].includes(shown) ? 1 : 0;

  // Next step for this quotation: build it, send it, wait for the answer, create the job card.
  let title = "", hint = "", action: React.ReactNode = null, concernFirst = false;
  if (!view.isLatest) {
    const latest = view.revisions[0];
    title = `This is an earlier revision`; hint = `The current one is ${latest.doc_no}.`;
    action = <Link className="btn" href={`/quotations/${latest.id}`}>Open {latest.doc_no}</Link>;
  } else if (converted) {
    title = "Job card created"; hint = view.job ? `The approved work is on job card ${view.job.doc_no}. Extra work found later is quoted from the job card.` : "";
    if (view.job) action = <Link className="btn green" href={`/jobs/${view.job.id}`}>Open job card {view.job.doc_no}</Link>;
  } else if (e.status === "lost") {
    title = "This quotation was cancelled"; hint = e.lost_reason ? `Reason: ${e.lost_reason}` : "";
  } else if (e.status === "approved") {
    title = "Create the job card";
    hint = `The customer approved ${approvedLines.length} line${approvedLines.length === 1 ? "" : "s"}${canSeePrices ? ` (AED ${D(quotations[0]?.approved_total ?? 0).toFixed(2)})` : ""}. Only the approved work goes on the job card; declined work stays here and on the car's deferred work.`;
    // One press: everything already known (customer, car, complaints, approved work) goes on the job card, which opens.
    // Nothing is typed again (UAT, 2 Dec). The car is checked in on the job card when it arrives.
    if (can(ctx, "jobs", "create", b)) action = <form action={createJobFromQuoteAction}><input type="hidden" name="enquiry_id" value={e.id} /><input type="hidden" name="$back" value={back} /><button className="btn green">Create job card</button></form>;
  } else {
    const pending = lines.filter((l) => l.approval_status === "pending") as { id: string; description: string }[];
    const step = quoteStep({ q: quotations[0], quoteLines: quotationLines, pending, approvals, canEdit: canQuote, canApprove: canAnywhere(ctx, "approvals", "view"), isJob: false, canSave: true });
    if (step) { title = step.title; hint = step.hint; action = <StepLinks links={step.links} />; }
    else if (shown === "declined") { title = "The customer declined"; hint = "Add other work and save a new revision, or cancel the quotation (button at the top)."; }
    else { title = "Add the work to quote"; hint = "Pick each job or part in the empty row at the bottom of the table, or add a whole service package."; action = <a className="btn green" href="#new-line">Add work</a>; }
    // Third UAT report, 3 Dec: a concern with no work comes first, so the panel never says "send" while it warns.
    // Once each concern has work or is put off, the step goes back to Send or Record the answer.
    if (view.isLatest && uncovered.length > 0 && step?.title !== "Waiting for manager approval" && pending.length > 0) {
      title = "Resolve the customer's concern";
      hint = `No work answers ${uncovered.map((u) => `"${u}"`).join(", ")}. Link a line to it, add the work for it, or press Not this visit if the customer is not doing it now. Then ${step?.title === "Wait for the customer's answer" ? "record the customer's answer" : step?.title === "Save the quotation" ? "save and send the quotation" : "send the quotation"}.`;
      action = canQuote ? <a className="btn green" href="#concerns">Resolve the concern</a> : null;
      concernFirst = true;
    }
  }
  // Client, 7 Dec: document numbers in the next step and the popups open their own screen (not this quotation itself).
  const tl = await textLinks(ctx, [hint, e.doc_no]);
  delete tl[q.doc_no];

  // One action spot (UAT, 2 Dec): when the Save bar is under the lines, the next step's buttons live there too.
  const showSave = !converted && needsSave(canQuote, open, lines);
  const latestQ = quotations[0];
  const saved = !!latestQ && ["ready_to_send", "sent", "pending_internal_approval"].includes(latestQ.status)
    && quoteIsCurrent(lines, quotationLines.filter((x: { quotation_id: string }) => x.quotation_id === latestQ.id));
  return (
    <>
      <PageHead title={`Quotation ${q.doc_no}`} sub={<>{e.customer_id ? <CustLink id={e.customer_id} ok={can(ctx, "customers", "view")}>{custName(e)}</CustLink> : ""}{`${e.vehicle_id ? ` · ${plate(e)} · ${e.make} ${e.model}` : ""} · ${e.branch_name}`}</>}>
        {concernFirst ? <span className="pill amber">Concern to resolve</span> : <Status s={shown} />}
        <Link className="btn ghost sm" href={`/enquiries/${e.id}`}>Enquiry {e.doc_no}</Link>
        {view.job && <Link className="btn ghost sm" href={`/jobs/${view.job.id}`}>Job card {view.job.doc_no}</Link>}
        <details className="moreacts"><summary className="btn ghost sm">More actions</summary><div className="moremenu">
        {canSeePrices && view.lines.length > 0 && <Link className="btn ghost sm" href={`/print/quotation/${q.id}`}>Print</Link>}
        {canSeePrices && view.lines.length > 0 && <PdfButton kind="quotation" id={q.id} className="btn ghost sm" />}
        {open && !converted && can(ctx, "customers", "edit", b) && <CancelDoc id="cancel-quotation" label="Cancel quotation" title={`Cancel quotation ${q.doc_no}`} action={lostEnquiryAction}
          fields={{ id: e.id, $back: back, $done: "Quotation cancelled" }} reasons={m0.lookups.filter((l: { list: string }) => l.list === "lost_reason")} button="Cancel the quotation"
          confirm="Cancel this quotation? The enquiry is closed with it."
          note={<LinkedText links={tl} text={q.sent_at ? `The quotation is withdrawn and enquiry ${e.doc_no} is closed as cancelled. Both stay on record.` : `Nothing was sent to the customer yet, so this simply discards it, with enquiry ${e.doc_no}. Both stay on record as cancelled.`} />} />}
        </div></details>
      </PageHead>
      <Flash sp={sp} />
      <ManualMessage ctx={ctx} id={sp.msg} back={`${back}?msg=${sp.msg ?? ""}`} />

      <div className="card nextstep">
        <div className="steps" aria-label="Quotation stages">{STEPS.map((n, i) => <span key={n} className={i < stepAt ? "done" : i === stepAt ? "on" : ""}>{i < stepAt ? "✓ " : ""}{n}</span>)}</div>
        <div><div className="small muted">Next step</div><h2 style={{ margin: "2px 0" }}>{title}</h2>{hint && <div className="small muted"><LinkedText text={hint} links={tl} /></div>}
          {view.isLatest && open && uncovered.length > 0 && !concernFirst && <div className="small" style={{ color: "var(--late)", marginTop: 4 }}><b>Before sending:</b> no work yet for {uncovered.map((u) => `"${u}"`).join(", ")}. <a href="#concerns">Fix it</a></div>}</div>
      </div>
      {/* The button for the next step is at the bottom of the page (UAT, 2 Dec). */}
      {action && !showSave && <div className="card nextstep nextact">
        <KeepAbove /><div className="nextrow">
          {/* Codex UAT, 3 Dec: the heading is shown once, at the top; the floating bar carries only the button. */}<span className="vh">Next step: {title}</span>
          <div className="shrink">{action}</div>
        </div>
      </div>}

      <div className="card" id="request">
        <h2>Customer request</h2>
        {/* The summary made from the complaints is not shown again above them (UAT, 2 Dec). */}
        {e.service_asked && e.service_asked !== summaryOf(e.complaints ?? "") && <p style={{ margin: "4px 0" }}><b>{e.service_asked}</b></p>}
        {e.complaints && <p className="small" style={{ whiteSpace: "pre-wrap", margin: "4px 0" }}><b>Complaints:</b> {e.complaints}</p>}
        {deferred.length > 0 && <div className="small" style={{ margin: "4px 0" }}><b>Not this visit (customer&apos;s choice):</b>{" "}
          {deferred.map((d) => <form key={d} action={deferConcernAction} style={{ display: "inline-flex", alignItems: "center", gap: 6, marginRight: 10 }}>
            <input type="hidden" name="enquiry_id" value={e.id} /><input type="hidden" name="$back" value={back} /><input type="hidden" name="concern" value={d} /><input type="hidden" name="on" value="0" />
            <span className="pill amber">{d}</span>{canQuote && open && <button className="btn ghost sm">Bring back</button>}</form>)}</div>}
        <p className="small muted" style={{ margin: 0 }}>From enquiry <Link href={`/enquiries/${e.id}`}>{e.doc_no}</Link> · {dt(e.created_at)} · advisor {e.assigned_name ?? "—"}. Each line below says which request it answers.</p>
      </div>

      {view.isLatest ? (
        <>
          {/* UAT, 3 Dec: a concern with no work on the quotation is shown, never turned into outside work by itself. */}
          {canQuote && open && uncovered.length > 0 && (
            <div className="callout warn" id="concerns"><div style={{ flex: 1 }}><b>{uncovered.length === 1 ? "This concern has no work yet:" : `${uncovered.length} concerns have no work yet:`}</b>
              <div className="small">Add the work below and pick the concern under &quot;For customer concern&quot;. If the customer is not doing it this visit, press Not this visit.</div>
              {uncovered.map((u) => (
                <div key={u} className="row concern-row" style={{ alignItems: "center", margin: "6px 0 0", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ flex: "1 1 200px" }}>• <b>{u}</b></span>
                  {linkable.length > 0 && <form action={linkConcernAction} className="row" style={{ gap: 6, flex: "0 1 auto", flexWrap: "wrap" }}>
                    <input type="hidden" name="enquiry_id" value={e.id} /><input type="hidden" name="$back" value={back} /><input type="hidden" name="concern" value={u} />
                    <select name="line_id" required defaultValue={linkable.length === 1 ? linkable[0].id : ""} data-add="off" aria-label={`Line that answers ${u}`} style={{ maxWidth: 300 }}>
                      {linkable.length > 1 && <option value="" disabled>Line that does this work…</option>}
                      {linkable.map((l) => <option key={l.id} value={l.id}>{l.line_no}. {l.description}{l.for_request ? ` (now for: ${l.for_request})` : ""}</option>)}</select>
                    <button className="btn green sm shrink">Link work</button></form>}
                  <form action={deferConcernAction}><input type="hidden" name="enquiry_id" value={e.id} /><input type="hidden" name="$back" value={back} /><input type="hidden" name="concern" value={u} /><input type="hidden" name="on" value="1" />
                    <button className="btn ghost sm shrink">Not this visit</button></form>
                </div>
              ))}</div></div>
          )}
          {canQuote && open && suggested.length > 0 && (
            <form action={addSuggestedAction} className="callout info">
              <input type="hidden" name="enquiry_id" value={e.id} /><input type="hidden" name="$back" value={back} />
              <div style={{ flex: 1 }}><b>Suggested from the complaints:</b>{" "}
                {suggested.length > 1 && <BulkSet kind="check" name="service_id" testId="bulk-suggested" title="Suggestions:" buttons={[{ label: "Select all", value: "on" }, { label: "Clear", value: "off" }]} />}
                {suggested.map((s) => <label key={s.id} className="shrink" style={{ marginRight: 12, whiteSpace: "nowrap" }}><input type="checkbox" name="service_id" value={s.id} defaultChecked /> {s.name}</label>)}</div>
              <button className="btn sm">Add to quotation</button>
            </form>
          )}
          {canQuote && open && withWork.length > 0 && (
            <form action={addComplaintWorkAction} className="callout info" style={{ alignItems: "center", gap: 8 }}>
              <input type="hidden" name="enquiry_id" value={e.id} /><input type="hidden" name="$back" value={back} />
              <label htmlFor="complaint_id" style={{ flex: "0 0 auto" }}><b>Add work for a complaint:</b></label>
              <select id="complaint_id" name="complaint_id" required data-add="off" style={{ flex: 1, maxWidth: 420 }}>
                <option value="">Choose the customer&apos;s complaint…</option>
                {[...new Set(withWork.map((w) => w.group_name))].map((g) => <optgroup key={g} label={g}>{withWork.filter((w) => w.group_name === g).map((w) => <option key={w.id} value={w.id}>{w.name_en}</option>)}</optgroup>)}
              </select>
              <button className="btn sm">Add its standard work</button>
              <span className="small muted">The service and parts set up for that complaint are added, each marked for it. Change them in the table.</span>
            </form>
          )}
          {!converted && <WorkLines itemLinks={can(ctx, "stock", "view")} tags={tags} save={showSave ? <SaveQuoteForm enquiryId={e.id} back={back} discountEdit={fieldLevel(ctx, "discount", b) === "edit"} isJob={false} q={quotations[0]} next={action} saved={saved} /> : null} quick={quick} owner={{ kind: "enquiry", id: e.id }} back={back} lines={lines} m={m} canEdit={canQuote} canSeePrices={canSeePrices}
            discountEdit={fieldLevel(ctx, "discount", b) === "edit"} priceEdit={fieldLevel(ctx, "selling_price", b) === "edit"} open={open} requests={requests} deferred={deferred} />}
          <QuotationPanel itemLinks={can(ctx, "stock", "view")} tags={tags} enquiryId={e.id} back={back} origin={origin} quotations={quotations} quotationLines={quotationLines} lines={lines}
            canEdit={canQuote && open} canSeePrices={canSeePrices} discountEdit={fieldLevel(ctx, "discount", b) === "edit"} open={open && !converted} isJob={false} saveBelowLines={!converted} linesShown={!converted} />
        </>
      ) : (
        <div className="card"><h2>Lines on {q.doc_no}</h2>
          <table><thead><tr><th>#</th><th>Line</th><th>For customer request</th><th className="num">Qty</th>{canSeePrices && <th className="num">Total</th>}<th>Customer</th></tr></thead>
            <tbody>{view.lines.map((l) => <tr key={l.id}><td>{l.line_no}</td><td><ItemLink id={l.link_item_id} ok={can(ctx, "stock", "view")}>{l.description}</ItemLink><ItemTag t={tagOf(tags, l)} /></td><td className="small">{l.for_request ?? "—"}</td><td className="num">{D(l.qty).toString()}</td>{canSeePrices && <td className="num"><Money v={l.line_total} /></td>}<td><Status s={l.decision} /></td></tr>)}
              {!view.lines.length && <tr><td colSpan={6} className="muted">No lines.</td></tr>}</tbody></table>
        </div>
      )}

      <details className="card fold after-next" open={view.revisions.length > 1}><summary><h2>Revisions <span className="small muted">({view.revisions.length})</span></h2></summary>
        <table><thead><tr><th>Revision</th><th>Status</th>{canSeePrices && <th className="num">Quoted</th>}{canSeePrices && <th className="num">Approved</th>}<th>Sent</th></tr></thead>
          <tbody>{view.revisions.map((r) => <tr key={r.id}><td>{r.id === id ? <b>{r.doc_no}</b> : <Link href={`/quotations/${r.id}`}>{r.doc_no}</Link>}</td><td><Status s={r.shown} /></td>
            {canSeePrices && <td className="num"><Money v={r.grand_total} /></td>}{canSeePrices && <td className="num"><Money v={r.approved_total} /></td>}<td className="small muted">{dt(r.sent_at) || "—"}</td></tr>)}</tbody></table>
      </details>
    </>
  );
}
