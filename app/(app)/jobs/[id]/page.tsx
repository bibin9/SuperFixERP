import { PdfButton } from "@/components/PdfButton";
import { NameSelect } from "@/components/CarFields";
import { KeepAbove } from "@/components/KeepAbove";
import { PhotoUpload } from "@/components/PhotoUpload";
import { RecordHistory } from "@/components/RecordHistory";
import { RunForm, RunsTable } from "@/components/RunsPanel";
import { runOptions, runsFor, canEditRuns } from "@/lib/services/runs";
import { docHistory } from "@/lib/services/history";
import { headers } from "next/headers";
import { requireCtx } from "@/lib/session";
import { getJob, nextStatuses, STATUS_LABEL, JOB_TYPE_LABEL, JOB_TYPES_CHOOSABLE, JOB_EDITABLE } from "@/lib/services/jobs";
import { masters } from "@/lib/services/masters";
import { can, canAnywhere, fieldLevel } from "@/lib/access";
import { quoteStep } from "@/lib/next-step";
import { StepLinks } from "@/components/StepLinks";
import { jobRelease } from "@/lib/services/billing";
import { statusAction, whatsappAction, newTimeAction, checkinAction, issueAllAction } from "@/app/actions";
import { checkinPhotos } from "@/lib/services/jobs";
import { askFeedbackAction } from "@/app/actions-front";
import { CarDamage } from "@/components/CarDamage";
import { SignaturePad } from "@/components/SignaturePad";
import { PHOTO_LABELS } from "@/lib/checkin";
import { WorkLines, QuotationPanel, SaveQuoteForm, needsSave, quoteIsCurrent } from "@/components/WorkPanel";
import { listBundles, rankForVehicle } from "@/lib/services/bundles";
import { ManualMessage } from "@/components/ManualMessage";
import { messagesFor } from "@/lib/services/messaging";
import { WorkshopPanel, jobTechCells, BulkAssign } from "@/components/WorkshopPanel";
import { markCompleteAction } from "@/app/actions-ops";
import { ConfirmButton } from "@/components/ConfirmButton";
import { unfinishedWork } from "@/lib/services/jobs";
import { Flash, Link, LinkedText, SignedName, Money, PageHead, Status, custName, plate, dt, label, CustLink } from "@/components/ui";
import { textLinks } from "@/lib/services/text-links";
import { D } from "@/lib/money";
import { itemTags } from "@/lib/services/item-tags";
import { withTx } from "@/lib/db";
import { Popup } from "@/components/Popup";
import { PaymentForm } from "@/components/PaymentForm";
import { CancelDoc } from "@/components/CancelDoc";
import { SaveSwitch } from "@/components/SaveSwitch";
import { quickSpec } from "@/lib/services/quick-add";
import { requestsOf } from "@/lib/services/quote-flow";
import { technicianGaps, techniciansAt } from "@/lib/services/technicians";
import { PR_STAGE_SQL, PR_UNDECIDED } from "@/lib/services/workshop";
import { jobSourcing } from "@/lib/services/part-sourcing";
import { jobLinePos, jobPoForm, jobPartsFlow, needsOrder } from "@/lib/services/job-po";
import { JobPoBar } from "@/components/JobPoPanel";

export default async function JobPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { job, lines, quotations, quotationLines, statusHistory, invoices, invoicedLineIds, warranty, approvals, canSeePrices } = await getJob(ctx, id);
  const invoicedLines = new Set(invoicedLineIds);
  // Client, 7 Dec: quotation, invoice and part numbers in the next step and the status history open their own screen.
  const tl = await textLinks(ctx, [...statusHistory.map((s) => s.reason), ...quotations.map((q) => q.doc_no), ...invoices.map((i) => i.doc_no), ...lines.map((l) => l.description)]);
  delete tl[job.doc_no];
  const [m0, bundles, photos] = await Promise.all([masters(ctx), listBundles(ctx), checkinPhotos(ctx, id)]);
  // Technicians and bays of the job's own branch, whichever branch is picked at the top of the screen.
  const floor = await withTx(ctx, async (c) => ({
    technicians: await techniciansAt(c, job.branch_id),
    bays: (await c.query("SELECT id, code FROM bay WHERE branch_id = $1 AND active ORDER BY code", [job.branch_id])).rows,
    techGaps: await technicianGaps(c, job.branch_id),
  }));
  const m = { ...m0, ...floor, bundles: rankForVehicle(bundles, job) };
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:3000"}`;
  const b = job.branch_id;
  const canEdit = can(ctx, "jobs", "edit", b);
  const canIssue = can(ctx, "stock", "edit", b);
  const discountEdit = fieldLevel(ctx, "discount", b) === "edit";
  const back = `/jobs/${id}`;
  // A job card made by the customer's approval is a draft until the car is here and the job card is saved (UAT, 2 Dec).
  const draft = !job.checked_in_at && ["approved", "awaiting_parts"].includes(job.status);
  const unbilled = lines.filter((l) => !l.removed && l.approval_status === "approved" && !l.warranty_claim_id && !invoicedLines.has(l.id)).length;
  const open = !["ready", "delivered", "invoiced", "closed", "cancelled"].includes(job.status);
  const msgs = canEdit ? await messagesFor(ctx, { jobId: id }) : [];
  const late = job.promised_at && new Date(job.promised_at) < new Date() && !["ready", "delivered", "invoiced", "closed", "cancelled"].includes(job.status);
  const manual = nextStatuses(job.status).filter((s) => !["approved", "ready", "delivered", "invoiced", "cancelled", "closed"].includes(s));
  const delayReasons = m.lookups.filter((l) => l.list === "delay_reason");
  // Approved labour lines nobody is assigned to yet: assigning them is the first step on a new job.
  // Approved work nobody is assigned to: before the start, or extra work the customer approved on a running job.
  const unassignedIds: string[] = ["approved", "awaiting_parts", "in_progress", "quality_check"].includes(job.status) ? await withTx(ctx, async (c) => (await c.query(
    `SELECT l.id FROM job_line l WHERE l.job_card_id = $1 AND NOT l.removed AND l.approval_status = 'approved' AND l.line_type IN ('labour','outside')
        AND l.technician_id IS NULL AND NOT EXISTS (SELECT 1 FROM job_assignment a WHERE a.job_line_id = l.id) ORDER BY l.line_no`, [id])).rows.map((r) => r.id)) : [];
  const unassigned = unassignedIds.length;
  // Technicians' part requests nobody has decided on yet (third UAT report, 3 Dec): they must be settled before the car goes.
  const undecidedParts: { part: string; stage: string }[] = await withTx(ctx, async (c) => (await c.query(
    `SELECT coalesce(i.part_no || ' · ' || i.description, pr.description) part, ${PR_STAGE_SQL} stage FROM part_request pr LEFT JOIN item i ON i.id = pr.item_id
      WHERE pr.job_card_id = $1 AND pr.status IN ('open','needs_quote') ORDER BY pr.requested_at`, [id])).rows.filter((r) => PR_UNDECIDED.includes(r.stage)));
  const partsList = undecidedParts.map((r) => r.part).join(", ");
  // "Found extra work" reports from technicians that nobody has quoted or turned down yet.
  const reports: { id: string; description: string; reported_name: string }[] = await withTx(ctx, async (c) => (await c.query(
    `SELECT x.id, x.description, u.full_name reported_name FROM extra_work_report x LEFT JOIN app_user u ON u.id = x.reported_by
      WHERE x.job_card_id = $1 AND x.status = 'open' ORDER BY x.reported_at`, [id])).rows);
  const tags = await itemTags(ctx, [...lines.map((l: { item_id?: string }) => l.item_id), ...quotationLines.map((l: { job_line_id?: string }) => l.job_line_id)]);
  const quick = { items: await quickSpec(ctx, "items"), services: await quickSpec(ctx, "services") };
  const canAssignTech = can(ctx, "workshop", "edit", b) || canEdit;
  // Parts first, technician second (UAT, 2 Dec): what is out of stock, what is on its way, what the store still has to issue.
  const sourcing = ["approved", "awaiting_parts", "in_progress", "quality_check"].includes(job.status) ? await jobSourcing(ctx, id) : null;
  const shortLines = lines.filter((l) => sourcing?.lines[l.id]);
  const toFind = shortLines.filter((l) => !sourcing!.lines[l.id].status);
  const onTheWay = shortLines.filter((l) => sourcing!.lines[l.id].status);
  const toIssueNow = lines.filter((l) => !l.removed && l.approval_status === "approved" && l.item_id && l.item_type !== "service" && !sourcing?.lines[l.id] && D(l.issued_qty).lt(l.qty));
  // Client, 5 Dec: purchase orders are raised from the job card (side panel) and their status shows on each line.
  const [linePos, poForm] = await Promise.all([jobLinePos(ctx, id), jobPoForm(ctx, id)]);
  // Client, 5 Dec: ordered, received and issued for every part, with the next button, in one panel on the job card.
  // Everyone who can open the job sees where its parts are; only the buttons follow each person's permissions.
  const parts = await jobPartsFlow(ctx, id);
  const poLink = canAnywhere(ctx, "purchasing", "view");
  const left = job.status === "in_progress" ? await withTx(ctx, (c) => unfinishedWork(c, id)) : [];
  // UAT, 3 Dec ("issue parts coming where?"): one press in the next-step spot issues every approved part in stock,
  // each line's open quantity, instead of opening each part's line on its own. A repeat press issues nothing twice.
  const issueKey = crypto.randomUUID();
  const issueAll = <form action={issueAllAction}><input type="hidden" name="job_id" value={id} /><input type="hidden" name="request_key" value={issueKey} /><input type="hidden" name="$back" value={`${back}#lines`} />
    {toIssueNow.map((l) => <input key={l.id} type="hidden" name={`qty.${l.id}`} value={D(l.qty).minus(l.issued_qty).toString()} />)}
    <button className="btn green">Issue the parts ({toIssueNow.length})</button></form>;
  // Other finished job cards of the same customer at this branch: they can go on one combined invoice.
  const otherJobs = ["ready", "delivered", "invoiced"].includes(job.status) && unbilled > 0 && can(ctx, "invoices", "create", b)
    ? await withTx(ctx, async (c) => Number((await c.query(
      `SELECT count(*) n FROM job_card j WHERE j.customer_id = $1 AND j.branch_id = $2 AND j.id <> $3 AND j.status IN ('ready','delivered','invoiced')
          AND EXISTS (SELECT 1 FROM job_line l WHERE l.job_card_id = j.id AND NOT l.removed AND l.approval_status = 'approved' AND l.warranty_claim_id IS NULL
                        AND NOT EXISTS (SELECT 1 FROM sales_invoice_line sil WHERE sil.job_line_id = l.id))`, [job.customer_id, b, id])).rows[0].n)) : 0;
  // The latest quality check (to say what failed) and whether the car may leave before the invoice is paid.
  // UAT, 7 Dec: the job type and, for a warranty comeback, the earlier job it comes back on (this car, any branch).
  const typeEdit = canEdit && job.job_type !== "quick" && JOB_EDITABLE.includes(job.status);
  const earlierJobs: { doc_no: string; doc_date: string; branch_code: string }[] = typeEdit ? await withTx(ctx, async (c) => (await c.query(
    "SELECT doc_no, doc_date::text, branch_code FROM vehicle_history($1) WHERE job_id <> $2 ORDER BY doc_date DESC, doc_no DESC LIMIT 30", [job.vehicle_id, id])).rows) : [];
  const lastQc = await withTx(ctx, async (c) => (await c.query("SELECT result, items, note FROM qc_check WHERE job_card_id = $1 ORDER BY checked_at DESC LIMIT 1", [id])).rows[0] ?? null);
  const release = !job.delivered_at && can(ctx, "jobs", "view", b) && ["ready", "delivered", "invoiced"].includes(job.status) ? await jobRelease(ctx, id) : null;
  const jobRuns = await runsFor(ctx, { jobId: id, enquiryOfJob: job.enquiry_id });
  const runEdit = canEditRuns(ctx, job.branch_id);
  const runsClosed = ["invoiced", "closed", "cancelled"].includes(job.status);
  const runDrivers = runEdit && !runsClosed ? (await runOptions(ctx, job.branch_id)).drivers : [];
  // Extra work on a checked-in job: its Send / Record answer buttons sit in the Save spot under the lines (UAT, 2 Dec).
  // Line check, 3 Dec: work added after check-in but before the parts were issued had no Send or Record answer at all.
  const extraOpen = ["in_progress", "quality_check", "ready"].includes(job.status) || (!!job.checked_in_at && ["approved", "awaiting_parts"].includes(job.status));
  const extraStep = extraOpen
    ? quoteStep({ q: quotations[0], quoteLines: quotationLines, pending: lines.filter((l) => !l.removed && l.approval_status === "pending") as { id: string; description: string }[], approvals, canEdit, canApprove: canAnywhere(ctx, "approvals", "view"), isJob: true, canSave: open })
    : null;
  // The next-step button also sits in the one action spot under the signature (UAT, 3 Dec: "it should be here").
  let stepBtn: React.ReactNode = null;
  // The check-in opens by itself until the car is checked in and signed; while it is open, its spot under the signature
  // carries the next step and the separate Next step card is not shown (UAT, 3 Dec: "no need 2 buttons").
  const checkinOpen = !job.checked_in_at || (!job.checkin_signature && !["invoiced", "closed", "cancelled"].includes(job.status));
  const spotHere = checkinOpen && canEdit && !["closed", "cancelled"].includes(job.status);
  return (
    <>
      <PageHead title={`Job card ${job.doc_no}`} sub={<>{`${plate(job)} · ${job.make} ${job.model} ${job.model_year ?? ""} · `}<CustLink id={job.customer_id} ok={can(ctx, "customers", "view")}>{custName(job)}</CustLink>{` · ${job.mobile} · ${job.branch_name}`}</>}>
        {/* A draft says what it is waiting for (UAT, 3 Dec): not "Approved" and "Draft" side by side. */}
        {draft ? <><span className="pill green">Customer approved</span><span className="pill amber">Awaiting vehicle check-in</span></> : <Status s={job.status} />}{late && <span className="pill red">Late</span>}{job.job_type === "warranty_comeback" && <span className="pill violet" data-testid="comeback-pill">Warranty comeback{job.original_job_no ? ` on ${job.original_job_no}` : ""}</span>}
        <Link className="btn ghost sm" href={`/vehicles/${job.vehicle_id}`}>Vehicle page</Link>
        <details className="moreacts"><summary className="btn ghost sm">More actions</summary><div className="moremenu">
        <Link className="btn ghost sm" href={`/print/job-card/${job.id}`}>Print job card</Link>
        <PdfButton kind="job_card" id={job.id} label="Job card PDF" className="btn ghost sm" />
        {poForm && poForm.lines.some(needsOrder) && <a className="btn ghost sm" href="#raise-po">Raise purchase order</a>}
        {parts && parts.rows.length > 0 && <a className="btn ghost sm" href="#job-parts">Parts: order, receive, issue</a>}
        {/* UAT, 3 Dec: one button on the job card; other status moves live here. */}
        {canEdit && !draft && manual.length > 0 && <form action={statusAction} className="moves">
          <input type="hidden" name="job_id" value={id} /><input type="hidden" name="version" value={job.version} />
          {late && !job.delay_reason && <select name="delay_reason" required defaultValue="" aria-label="Delay reason"><option value="" disabled>Delay reason (job is late)</option>{delayReasons.map((r) => <option key={r.code}>{r.name_en}</option>)}</select>}
          {manual.map((st) => <button key={st} name="to" value={st} className="btn ghost sm">Move to {STATUS_LABEL[st]}</button>)}</form>}
        {otherJobs > 0 && <Link className="btn ghost sm" href={`/invoices/combined?customer=${job.customer_id}`}>One invoice for several cars ({otherJobs + 1})</Link>}
        {runEdit && !runsClosed && <Popup id="schedule-run" wide title="Schedule a pickup, drop-off or recovery" label="Pickup / drop-off" className="btn ghost sm">
          <RunForm back={`/jobs/${id}#runs`} drivers={runDrivers} jobId={id} canCharge={canSeePrices} defaults={{ type: "drop_off", from: job.branch_name ?? "" }}
            chargeTarget={["approved", "awaiting_parts", "in_progress", "quality_check"].includes(job.status) ? "job" : null} /></Popup>}
        {can(ctx, "jobs", "cancel", b) && nextStatuses(job.status).includes("cancelled") && <CancelDoc id="cancel-job" label="Cancel job card" title={`Cancel job card ${job.doc_no}`} action={statusAction}
          fields={{ job_id: id, to: "cancelled" }} reasons={m.lookups.filter((l: { list: string }) => l.list === "lost_reason")} button="Cancel the job card"
          confirm="Cancel this job card? Reserved parts go back to stock."
          note="Reserved parts go back to stock, open part requests and extra-work reports are closed, and anyone clocked in is clocked out. The job card stays on record as cancelled. It cannot be cancelled once parts were issued, a part was bought for it, a deposit was taken or it was invoiced." />}
        </div></details>
      </PageHead>
      <Flash sp={sp} />
      <ManualMessage ctx={ctx} id={sp.msg} back={`${back}?msg=${sp.msg ?? ""}`} />
      <p className="small muted">Created from enquiry <Link href={`/enquiries/${job.enquiry_id}`}>{job.enquiry_no}</Link>{job.source_quote_no ? <> and the approved quotation <Link href={`/quotations/${job.source_quotation_id}`}>{job.source_quote_no}</Link></> : " after the customer approved the quotation"}.</p>

      {photos.some((p) => p.mime.startsWith("image/") && p.mime !== "image/heic") && (
        <div className="jobthumbs" aria-label="Photos of the car">
          {photos.filter((p) => p.mime.startsWith("image/") && p.mime !== "image/heic").slice(0, 8).map((p) => (
            <a key={p.id} href={`/api/attachments/${p.id}`} target="_blank" rel="noreferrer" title={p.file_name}>
              {/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/api/attachments/${p.id}`} alt={p.file_name.replace(/\.[a-z0-9]+$/i, "")} loading="lazy" />
            </a>))}
          <a className="small" href="#checkin">{photos.length} photo{photos.length === 1 ? "" : "s"}</a>
        </div>
      )}

      {(() => {
        // One clear next step for the stage the job is at; everything else stays below or under "More".
        const openInv = invoices.find((i) => D(i.paid_amount).plus(i.credited_amount).lt(i.grand_total));
        const canInvoice = canSeePrices && can(ctx, "invoices", "create", b);
        const delivered = !!job.delivered_at;
        const rank = ({ approved: 0, awaiting_parts: 0, in_progress: 1, quality_check: 2, ready: 3, delivered: 3, invoiced: 3, closed: 9 } as Record<string, number>)[job.status] ?? -1;
        const steps: [string, boolean][] = [
          ["Approved", rank >= 0], ["Work", rank >= 2], ["Quality check", rank >= 3], ["Ready", rank >= 3],
          ["Invoiced", invoices.length > 0 && unbilled === 0], ["Paid", invoices.length > 0 && !openInv], ["Handed over", delivered],
        ];
        // Someone who only works on the floor (technician): their buttons are on My jobs, not here.
        const floorOnly = !canEdit && !canAssignTech;
        const pendingLines = lines.filter((l) => !l.removed && l.approval_status === "pending") as { id: string; description: string }[];
        const qstep = extraOpen
          ? quoteStep({ q: quotations[0], quoteLines: quotationLines, pending: pendingLines, approvals, canEdit, canApprove: canAnywhere(ctx, "approvals", "view"), isJob: true, canSave: open })
          : null;
        let title = "", hint = "", primary: React.ReactNode = null, primaryTo = "", who = "", at = "";
        const go = (href: string, text: string) => <Link className="btn green" href={href}>{text}</Link>;
        if (job.status === "cancelled") { title = "This job was cancelled"; hint = job.cancel_reason ? `Reason: ${job.cancel_reason}` : ""; }
        else if (job.status === "closed" && undecidedParts.length) {
          title = "Decide the part request"; hint = `Paid and handed over, but the technician's request for ${partsList} was never decided. Choose Not required this visit or Follow up separately.`;
          if (canEdit) primary = go("#part-requests", "Decide the part request"); else who = "The service advisor decides it.";
        }
        else if (job.status === "closed") { title = "Job finished"; hint = "Paid and handed over. Nothing left to do."; }
        else if (["ready", "invoiced"].includes(job.status) && !delivered && undecidedParts.length) {
          // Before the handover: the store would otherwise keep the request after the car has gone.
          title = "Decide the part request"; hint = `The technician asked for ${partsList} and it was not quoted. Decide it before the car is handed over: Not required this visit, or Follow up separately.`;
          if (canEdit) primary = go("#part-requests", "Decide the part request"); else who = "The service advisor decides it before the handover.";
        }
        else if ((job.status === "approved" || job.status === "awaiting_parts") && !job.checked_in_at) {
          // The job card can be made before the car arrives (UAT, 2 Dec); work starts only after check-in.
          title = "Draft: complete the job card when the car arrives";
          hint = `Customer, car, complaints and the approved work are already filled in from the quotation. When the car is here, enter the odometer, fuel and any missing vehicle details, mark the damage, take the photos and press Save job card. Nobody can clock in before that.${toFind.length ? ` Meanwhile, find the parts that are not in stock: ${toFind.map((l) => l.description).join(", ")}.` : ""}`;
          if (canEdit) primary = toFind.length > 0 ? <a className="btn ghost" href={`#source-${toFind[0].id}`}>Find the missing parts</a> : <a className="btn green" href="#checkin">Complete check-in</a>;
          else who = "A branch user checks the car in.";
        }
        else if ((job.status === "approved" || job.status === "awaiting_parts") && toFind.length > 0) {
          // Out of stock here: the popup shows the other branches that have it (transfer request) or raises a purchase order.
          title = "Get the parts that are not in stock";
          hint = `Not in stock here: ${toFind.map((l) => `${l.description} (${sourcing!.lines[l.id].short} short)`).join(", ")}. Ask a branch that has it for a transfer, or order it from a supplier. Technicians are assigned once the parts are here.`;
          if (sourcing!.canTransfer || sourcing!.canOrder) primary = <a className="btn green" href={`#source-${toFind[0].id}`}>Find the part</a>;
          else who = "A branch user or Procurement orders the part.";
        }
        else if ((job.status === "approved" || job.status === "awaiting_parts") && onTheWay.length > 0) {
          title = "Waiting for parts";
          hint = `${onTheWay.map((l) => `${l.description}: ${sourcing!.lines[l.id].status}`).join(". ")}. When the part is received it is issued to this job, then technicians are assigned.`;
          primary = <a className="btn ghost" href={`#source-${onTheWay[0].id}`}>See where the part is</a>;
        }
        else if ((job.status === "approved" || job.status === "awaiting_parts") && toIssueNow.length > 0) {
          title = "Issue the parts";
          hint = `Issue ${toIssueNow.map((l) => l.description).join(", ")} to this job first. Technicians are assigned once the parts are issued.`;
          if (canIssue) primary = issueAll;
          else who = "Procurement or a branch user with store access issues them.";
        }
        else if ((job.status === "approved" || job.status === "awaiting_parts") && unassigned > 0) {
          if (canAssignTech) {
            title = "Assign technicians"; hint = `The parts are here. ${unassigned} work line${unassigned > 1 ? "s have" : " has"} no technician yet. Assign one technician to the whole job, or tick the lines for each person.`;
            primary = <BulkAssign job={job} lines={lines} m={m} back={back} unassignedIds={unassignedIds} />;
          } else { title = "Waiting for technicians to be assigned"; hint = `${unassigned} work line${unassigned > 1 ? "s have" : " has"} no technician yet.`; who = "A branch user assigns technicians."; }
        } else if (job.status === "approved" || job.status === "awaiting_parts") {
          const back = lines.filter((l) => !l.removed && D(l.back_ordered ?? 0).gt(0)).map((l) => l.description);
          title = job.status === "awaiting_parts" ? "Waiting for parts" : "Start the work";
          hint = job.status === "awaiting_parts"
            ? `${back.length ? `Still to arrive: ${back.join(", ")}. ` : ""}Start once the parts arrive. Part requests are under Workshop below.`
            : "Technicians are assigned. Start the job when the car is in the bay. A technician clocking in on My jobs starts it too.";
          primaryTo = "in_progress";
          if (floorOnly) who = "Technicians: tap Clock in on My jobs when you begin. The job moves to In progress by itself.";
          else if (!canEdit) who = "A branch user starts the job.";
        } else if (["in_progress", "quality_check"].includes(job.status) && reports.length && !qstep && open) {
          // A technician found more work: the advisor adds it so it can be quoted (UAT, 2 Dec: it was not in Next step at all).
          const found = reports.map((r) => `${r.description}${r.reported_name ? ` (${r.reported_name})` : ""}`).join(", ");
          title = "Quote the extra work the technician found";
          hint = `Found: ${found}. Send it to the customer: pick the work or part and a revised quotation is made. Or mark it Not needed.`;
          if (canEdit) primary = <a className="btn green" href={`#send-extra-${reports[0].id}`}>Send to customer</a>;
          else who = "The service advisor does this step.";
          at = job.status === "in_progress" ? "Work" : "Quality check";
        } else if (["in_progress", "quality_check"].includes(job.status) && unassigned > 0 && !qstep) {
          // Extra work the customer approved has nobody on it, so no technician sees it on My jobs.
          const names = lines.filter((l) => unassignedIds.includes(l.id)).map((l) => l.description).join(", ");
          title = "Assign the extra work";
          hint = `The customer approved ${names}, but no technician is assigned, so it is not on anyone's My jobs yet. Choose who does it.`
            + (job.status === "quality_check" ? " Then move the job back to In progress under More so the work can be done." : "");
          if (canAssignTech) primary = <BulkAssign job={job} lines={lines} m={m} back={back} unassignedIds={unassignedIds} />;
          else who = "A branch user assigns technicians.";
          at = job.status === "in_progress" ? "Work" : "Quality check";
        } else if (qstep) {
          // Extra work waiting on its quotation stops quality check and invoicing, so it comes first.
          title = qstep.title; hint = qstep.hint;
          // The buttons themselves are in the one action spot under the job lines.
          primary = qstep.links.length ? (needsSave(canEdit, open, lines) ? <a className="btn green" href="#save-quote">Go to the extra work</a> : <StepLinks links={qstep.links} />) : null;
          if (!qstep.links.length && !canEdit) who = "The service advisor does this step.";
          at = job.status === "in_progress" ? "Work" : job.status === "quality_check" ? "Quality check" : "";
        } else if (job.status === "in_progress") {
          const toIssue = lines.filter((l) => !l.removed && l.approval_status === "approved" && ["part", "consumable"].includes(l.line_type) && l.item_type !== "service" && D(l.issued_qty).lt(l.qty));
          const failed = lastQc?.result === "fail" ? (lastQc.items as { label: string; result: string; note?: string }[]).filter((i) => i.result === "failed") : [];
          if (toIssue.length) {
            const short = toIssue.find((l) => sourcing?.lines[l.id] && !sourcing.lines[l.id].status);
            title = short ? "Get the part that is not in stock" : "Issue the parts";
            hint = short ? `${short.description} is not in stock here. Ask a branch that has it for a transfer, or order it from a supplier.`
              : `The store still has to issue ${toIssue.map((l) => l.description).join(", ")}. Then send the job to quality check.`;
            if (short && (sourcing!.canTransfer || sourcing!.canOrder)) primary = <a className="btn green" href={`#source-${short.id}`}>Find the part</a>;
            else if (canIssue && toIssueNow.length) primary = issueAll; else if (canIssue) primary = <a className="btn green" href={`#line-${toIssue[0].id}`}>Issue the parts</a>; else who = "Procurement or a branch user with store access issues them. Ask them if the technician is waiting.";
          } else if (left.length) {
            // UAT, 3 Dec: the quality check comes only once the work is finished. The technician confirms it on My jobs;
            // if their phone or tablet is not working, the branch user marks it complete for them (recorded).
            const who2 = (k: string) => [...new Set(left.filter((r) => k === "w" ? ["clock_in", "resume"].includes(r.last ?? "") : k === "p" ? r.last === "pause" : !r.last).map((r) => r.full_name))];
            const parts = [who2("w").length ? `working: ${who2("w").join(", ")}` : "", who2("p").length ? `paused: ${who2("p").join(", ")}` : "", who2("n").length ? `not started: ${who2("n").join(", ")}` : ""].filter(Boolean);
            title = failed.length ? "Fix what failed the quality check" : "Waiting for the technicians to finish";
            hint = `${failed.length ? `Failed: ${failed.map((i) => `${i.label}${i.note ? ` (${i.note})` : ""}`).join(", ")}. ` : ""}Still open (${parts.join("; ")}). The technician taps Work finished on My jobs. If their phone or tablet is not working and they confirm the work is done, mark it complete here.`;
            if (canAssignTech) primary = <form action={markCompleteAction}><input type="hidden" name="job_id" value={id} /><input type="hidden" name="$back" value={back} />
              <ConfirmButton className="btn green" message={`Mark the work complete for ${[...new Set(left.map((r) => r.full_name))].join(", ")}? Do this only when the technician confirms it is done. It is recorded under your name.`}>Mark work complete</ConfirmButton></form>;
            if (floorOnly) who = "Technicians: when your work is finished, tap Work finished on My jobs.";
          } else {
            title = failed.length ? "Fix what failed the quality check" : "Send to quality check";
            hint = failed.length
              ? `Failed: ${failed.map((i) => `${i.label}${i.note ? ` (${i.note})` : ""}`).join(", ")}${lastQc?.note ? `. ${lastQc.note}` : ""}. When it is fixed, send the job to quality check again.`
              : "When the technicians have finished all the work.";
            primaryTo = "quality_check";
            if (floorOnly) who = "Technicians: when your work is finished, tap Clock out on My jobs and tell the branch user.";
            else if (!canEdit) who = "A branch user sends the job to quality check.";
          }
        }
        else if (job.status === "quality_check") {
          title = "Record the quality check"; hint = "A pass makes the car Ready.";
          if (late && !job.delay_reason) hint += " The job is past its promised time: choose the delay reason in the quality check form.";
          if (can(ctx, "workshop", "edit", b)) primary = <a className="btn green" href="#qc-form">Record the quality check</a>; else { hint = "Waiting for the quality check."; who = "A branch user records it (not the technician who did the work)."; }
        } else if (unbilled > 0) {
          title = job.status === "invoiced" ? "Invoice the rest" : "Prepare the invoice"; hint = "Check the lines, change them if needed, then post.";
          if (canInvoice) primary = go(`/jobs/${id}/invoice`, title);
          else who = "The service advisor or the cashier prepares the invoice.";
          if (canInvoice && otherJobs > 0) hint += ` This customer has ${otherJobs} other finished job card${otherJobs > 1 ? "s" : ""} waiting: you can bill them together on one invoice (More actions, One invoice for several cars).`;
        } else if (openInv && !delivered && release?.basis && release.basis !== "paid") {
          // Credit customer (or released by a manager): the car may leave now; the invoice is paid later.
          title = "Hand the car over"; at = "Handed over";
          hint = `${release.basis === "credit_terms" ? "The customer is on credit terms" : "A manager released the car on credit"}, so the car can go now. Invoice ${openInv.doc_no} stays open until it is paid.`;
          if (canEdit) primary = go("#delivery", "Open delivery");
          if (!canEdit) who = "The service advisor hands the car over.";
        } else if (openInv) {
          title = "Take payment"; hint = `Invoice ${openInv.doc_no} still has money owing.`;
          if (!delivered) hint += release?.canRelease ? " The car leaves once it is paid, or you can release it on credit under Delivery below." : " The car leaves once it is paid, or a manager can release it on credit.";
          // Client, 5 Dec: the payment is taken right here in a popup (cash, card, transfer, cheque, or split over several).
          if (canInvoice) {
            const due = D(openInv.grand_total).minus(openInv.paid_amount).minus(openInv.credited_amount);
            primary = <Popup id="take-payment" wide title={`Take payment: invoice ${openInv.doc_no}`} label="Take payment" className="btn green">
              <p className="small" style={{ marginTop: 0 }}>Invoice <b>{openInv.doc_no}</b> · {openInv.bill_to_name} · total <Money v={openInv.grand_total} /> · paid <Money v={openInv.paid_amount} /> · <b>AED {due.toFixed(2)} to pay</b></p>
              <PaymentForm ledgers={m.intoLedgers} invoiceId={openInv.id} open={due.toFixed(2)} methods={m.paymentMethods} cardTypes={m.cardTypes} back={`/jobs/${id}`} id="job-payment-form" />
              <p className="small muted" style={{ marginTop: 8 }}>To use money held for the customer or print the invoice, <Link href={`/invoices/${openInv.id}`}>open invoice {openInv.doc_no}</Link>.</p>
            </Popup>;
          } else who = "The cashier or the service advisor takes the payment.";
        } else if (!delivered) { title = "Hand the car over"; hint = "Fill in the delivery checklist below."; if (canEdit) primary = go("#delivery", "Open delivery"); else who = "The service advisor hands the car over."; }
        else { title = "Waiting to close"; hint = "The job closes by itself once every invoice is paid."; }
        const current = at ? steps.findIndex(([n]) => n === at) : steps.findIndex(([, done]) => !done);
        const nextBtn = <>{primaryTo && canEdit ? (
                  <form action={statusAction} className="row" style={{ alignItems: "flex-end" }}>
                    <input type="hidden" name="job_id" value={id} /><input type="hidden" name="version" value={job.version} />
                    {late && !job.delay_reason && <div className="field"><label>Delay reason (job is late)</label><select name="delay_reason" required defaultValue=""><option value="" disabled>Choose a reason</option>{delayReasons.map((r) => <option key={r.code}>{r.name_en}</option>)}</select></div>}
                    <button name="to" value={primaryTo} className="btn green shrink">{STATUS_LABEL[primaryTo] === "In progress" ? "Start work" : "Send to quality check"}</button>
                  </form>
                ) : primary}</>;
        stepBtn = draft && !toFind.length ? null : nextBtn;
        return (
          <>
          {/* The stages and what comes next stay at the top; the button for it is at the bottom of the page (UAT, 2 Dec). */}
          <div className="card nextstep">
            <div className="steps" aria-label="Job stages">{steps.map(([n, done], k) => <span key={n} className={done ? "done" : k === current ? "on" : ""}>{done ? "✓ " : ""}{n}</span>)}</div>
            <div><div className="small muted">Next step</div><h2 style={{ margin: "2px 0" }}>{title}</h2>{hint && <div className="small muted"><LinkedText text={hint} links={tl} /></div>}
              {who && <div className="small" style={{ marginTop: 4 }}><b>Who does this:</b> {who}{floorOnly && <> <Link href="/my-jobs">Open My jobs</Link></>}</div>}</div>
          </div>
          {/* A draft is saved with Save job card inside the check-in just above, so no second button here (UAT, 3 Dec). */}
          {/* UAT, 3 Dec: the next step floats at the bottom of the screen at every stage, so it is the one button to look for.
              While the job card is still a draft, Save job card in the check-in is that button instead. */}
          {(!spotHere || stepBtn) && <div className="card nextstep nextact" id="move">
            <KeepAbove /><div className="nextrow">
              {/* Codex UAT, 3 Dec: the heading is shown once, at the top; the floating bar carries only the button. */}<span className="vh">Next step: {title}</span>
              <div className="shrink">{spotHere ? stepBtn : nextBtn}</div>
            </div>
          </div>}
          </>
        );
      })()}

      <WorkLines itemLinks={can(ctx, "stock", "view")} tags={tags} techCells={await jobTechCells({ ctx, job, lines, m, back, canAddUsers: can(ctx, "admin", "edit") })} save={needsSave(canEdit, open, lines) ? <SaveQuoteForm enquiryId={job.enquiry_id} back={back} discountEdit={discountEdit} isJob q={quotations[0]}
        next={extraStep?.links.length ? <StepLinks links={extraStep.links} /> : undefined}
        saved={!!quotations[0] && ["ready_to_send", "sent", "pending_internal_approval"].includes(quotations[0].status) && quoteIsCurrent(lines, quotationLines.filter((x: { quotation_id: string }) => x.quotation_id === quotations[0].id))} /> : null} quick={quick} sourcing={sourcing} poStatus={linePos} poLink={poLink} toolbar={<JobPoBar itemLinks={can(ctx, "stock", "view")} jobId={id} back={back} form={poForm} pos={linePos} canSeePo={poLink} parts={parts} />} owner={{ kind: "job", id }} back={back} lines={lines} m={m} canEdit={canEdit} canSeePrices={canSeePrices} canIssue={canIssue && !draft} canWithdraw={can(ctx, "jobs", "cancel", b) && !["closed", "cancelled"].includes(job.status)} billedIds={invoicedLineIds}
        discountEdit={discountEdit} priceEdit={fieldLevel(ctx, "selling_price", b) === "edit"} open={open} reports={reports} requests={requestsOf(job.enquiry_asked, job.enquiry_complaints ?? job.complaints)} />

      <details className="card fold" id="checkin" open={checkinOpen}>
        <summary><h2>{draft ? "Complete the job card: vehicle, check-in and photos" : "Check-in: odometer, damage, photos and signature"} <span className="small muted">{!job.checked_in_at ? "draft, waiting for the car" : job.checkin_signature ? `checked in · signed by ${job.checkin_signed_name} · ${photos.length} photo${photos.length === 1 ? "" : "s"}` : `checked in ${dt(job.checked_in_at)} · not signed yet`}</span></h2></summary>
        <div className="checkin-grid">
          <div>
            <h3>{draft ? "The car on arrival" : "Damage on arrival"}</h3>
            {canEdit && !["closed", "cancelled"].includes(job.status) ? (
              <form action={checkinAction} id="checkin-form" encType="multipart/form-data">
                <input type="hidden" name="job_id" value={id} />
                {draft && <input type="hidden" name="$draft" value="1" />}
                <div className="row">
                  <div className="field"><label>Odometer (km)</label><input name="odometer_in" inputMode="numeric" defaultValue={job.odometer_in ?? job.enquiry_odometer ?? ""} required={!job.odometer_in}
                    placeholder={job.vehicle_odometer ? `last ${job.vehicle_odometer}` : ""} />{job.vehicle_odometer && !job.odometer_in ? <span className="small muted">Last reading {Number(job.vehicle_odometer).toLocaleString()} km</span> : null}</div>
                  <div className="field"><label>Fuel (0 to 8)</label><input name="fuel_level" type="number" min={0} max={8} defaultValue={job.fuel_level ?? job.enquiry_fuel ?? ""} /></div>
                  {!job.vin ? <div className="field"><label>VIN (chassis no.)</label><input name="vin" maxLength={17} autoCapitalize="characters" placeholder="Not on the car's record yet" /></div>
                    : <div className="field"><label>VIN</label><div className="small" style={{ padding: "8px 0" }}>{job.vin}</div></div>}
                  <NameSelect name="colour" label="Colour" values={m.colours} value={job.colour} add="vehicle-colours" />
                </div>
                {typeEdit && <div className="row" data-testid="job-type-fields">
                  <div className="field"><label htmlFor="job_type">Job type</label><select id="job_type" name="job_type" defaultValue={job.job_type}>{JOB_TYPES_CHOOSABLE.map((t) => <option key={t} value={t}>{JOB_TYPE_LABEL[t]}</option>)}</select></div>
                  <div className="field"><label htmlFor="original_job_no">Original job no. (warranty comebacks)</label><input id="original_job_no" name="original_job_no" list="earlier-jobs" defaultValue={job.original_job_no ?? ""} autoCapitalize="characters"
                    placeholder={earlierJobs[0]?.doc_no ?? "Earlier job card number"} /><datalist id="earlier-jobs">{earlierJobs.map((e) => <option key={e.doc_no} value={e.doc_no}>{`${e.doc_date} · ${e.branch_code}`}</option>)}</datalist>
                    <span className="small muted">{earlierJobs.length ? `This car's earlier jobs: ${earlierJobs.slice(0, 3).map((e) => e.doc_no).join(", ")}${earlierJobs.length > 3 ? "…" : ""}` : "No earlier job for this car yet."}</span></div>
                </div>}
                <CarDamage initial={job.damage_marks ?? []} />
                {!job.checkin_signature && <>
                  <h3>Customer&apos;s signature</h3>
                  <p className="small muted">The customer agrees the car&apos;s condition, the complaints and the valuables listed.</p>
                  <div className="field"><label>Signed by</label><input name="signed_name" defaultValue={custName(job)} /></div>
                  <SignaturePad />
                </>}
                {draft && <>
                  <h3>Photos of the car</h3>
                  <p className="small muted">Take them now; they are saved with the job card. More can be added later on the right.</p>
                  <div className="row">{["Front", "Rear", "Left side", "Right side"].map((l) => <div key={l} className="field"><label>{l}</label><input type="file" name={`photo_${l.replace(/ /g, "_")}`} accept="image/jpeg,image/png,image/webp,image/heic" capture="environment" /></div>)}</div>
                </>}
              </form>
            ) : <CarDamage initial={job.damage_marks ?? []} readOnly />}
            {/* Save job card right under the signature while the check-in is changed; the next step floats at the bottom (UAT, 3 Dec). */}
            {canEdit && !["closed", "cancelled"].includes(job.status) && <div className="row checkin-act" style={{ marginTop: 10 }}>
              <SaveSwitch form="checkin-form" saved={!draft} save={<button className="btn green" form="checkin-form">Save job card</button>} next={null}
                saveNote={draft ? "Saves the odometer, fuel, vehicle details, damage, photos and signature." : "You changed the check-in: save it."} />
            </div>}
            {job.checkin_signature && <div className="sigshow"><div className="small muted">Signed by <b><SignedName name={job.checkin_signed_name} c={job} ok={can(ctx, "customers", "view")} /></b> · {dt(job.checkin_signed_at)}</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}<img src={job.checkin_signature} alt={`Signature of ${job.checkin_signed_name ?? "the customer"}`} /></div>}
          </div>
          <div>
            <h3>Photos ({photos.length})</h3>
            <div className="photos">
              {photos.map((p) => <a key={p.id} href={`/api/attachments/${p.id}`} target="_blank" rel="noreferrer" className="photo">{p.mime.startsWith("image/") && p.mime !== "image/heic" ? <>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/api/attachments/${p.id}`} alt={p.file_name} loading="lazy" /></> : <span>PDF</span>}<span className="plabel">{p.file_name.replace(/\.[a-z0-9]+$/i, "")}</span></a>)}
              {!photos.length && <p className="muted small">No photos yet.</p>}
            </div>
            {canEdit && !["closed", "cancelled"].includes(job.status) && (
              <PhotoUpload jobId={id} labels={PHOTO_LABELS} />
            )}
            <p className="small muted">JPG, PNG or HEIC, up to 5 MB each, at most 12 per job card.</p>
          </div>
        </div>
      </details>

      <div className="grid2">
        <div className="card"><h2>Check-in</h2>
          <div className="small">Odometer <b>{job.odometer_in?.toLocaleString() ?? "—"} km</b> · fuel <b>{job.fuel_level ?? "—"}/8</b></div>
          <div className="small" data-testid="job-type">Job type <b>{JOB_TYPE_LABEL[job.job_type] ?? job.job_type}</b>{job.original_job_id && job.original_job_no ? <> · comeback on <Link href={`/jobs/${job.original_job_id}`}>{job.original_job_no}</Link></> : null}</div>
          <div className="small">Promised <b>{dt(job.promised_at) || "—"}</b> · advisor {job.advisor_name}</div>
          {job.lpo_no && <div className="small">LPO {job.lpo_no}</div>}
          {job.enquiry_asked && <p className="small"><b>Customer asked for:</b> {job.enquiry_asked}</p>}
          <p className="small" style={{ whiteSpace: "pre-wrap" }}><b>Complaints:</b> {job.complaints || "—"}</p>
          {job.valuables && <p className="small"><b>Valuables in the car:</b> {job.valuables}</p>}
          {/* Everything entered on the enquiry stays visible on the job card (UAT, 29 Nov). */}
          {job.enquiry_id && !String(job.enquiry_no ?? "").startsWith("LEGACY-") && (
            <details className="more" open style={{ marginTop: 8 }}><summary className="small"><b>From enquiry {job.enquiry_no}</b></summary>
              <table className="kv small"><tbody>
                <tr><th>Enquiry date</th><td>{job.enquiry_date ? job.enquiry_date.split("-").reverse().join("/") : "—"}</td></tr>
                <tr><th>Customer asked for</th><td>{job.enquiry_asked || "—"}</td></tr>
                <tr><th>Source</th><td>{label(job.enquiry_source) || "—"}</td></tr>
                <tr><th>Enquiry advisor</th><td>{job.enquiry_advisor ?? "—"}</td></tr>
                {(job.enquiry_contact || job.enquiry_contact_mobile) && <tr><th>Contact</th><td>{[job.enquiry_contact, job.enquiry_contact_mobile].filter(Boolean).join(" · ")}</td></tr>}
                <tr><th>Follow up at</th><td>{dt(job.enquiry_follow_up) || "—"}</td></tr>
                <tr><th>Odometer and fuel at the enquiry</th><td>{job.enquiry_odometer != null ? `${Number(job.enquiry_odometer).toLocaleString()} km` : "—"} · {job.enquiry_fuel != null ? `${job.enquiry_fuel}/8` : "—"}</td></tr>
                <tr><th>Complaints at the enquiry</th><td style={{ whiteSpace: "pre-wrap" }}>{job.enquiry_complaints || "—"}</td></tr>
                <tr><th>Valuables at the enquiry</th><td>{job.enquiry_valuables || "—"}</td></tr>
                <tr><th>Notes</th><td style={{ whiteSpace: "pre-wrap" }}>{job.enquiry_notes || "—"}</td></tr>
              </tbody></table>
            </details>
          )}
          {job.delay_reason && <p className="small"><b>Delay reason:</b> {job.delay_reason} {job.delay_note}</p>}
          {canEdit && !["ready", "delivered", "invoiced", "closed", "cancelled"].includes(job.status) && (
            <div className="popbtns"><Popup id="newtime" title={late ? "Running late: send the customer a new time" : "Change the promised time"} label={late ? "Running late: send a new time" : "Change the promised time"} className={late ? "btn amber sm" : "btn ghost sm"}>
              <form action={newTimeAction}>
                <input type="hidden" name="job_id" value={id} /><input type="hidden" name="$back" value={back} />
                <div className="field"><label>New promised time</label><input type="datetime-local" name="promised_at" required /></div>
                <div className="field"><label>Delay reason</label><select name="delay_reason" required defaultValue=""><option value="" disabled>Choose a reason</option>{delayReasons.map((r) => <option key={r.code}>{r.name_en}</option>)}</select></div>
                <div className="field"><label>Note (not sent)</label><input name="delay_note" /></div>
                <button className="btn wa">Send new time</button>
              </form>
            </Popup></div>
          )}
        </div>
        <div className="card"><h2>Customer and invoices</h2>
          {invoices.map((i) => <div key={i.id} className="small">Invoice <Link href={`/invoices/${i.id}`}>{i.doc_no}</Link> · <CustLink id={i.customer_id} ok={can(ctx, "customers", "view")}>{i.bill_to_name}</CustLink> · <Money v={i.grand_total} /> · paid <Money v={i.paid_amount} />{Number(i.credited_amount) > 0 && <> · credited <Money v={i.credited_amount} /></>}</div>)}
          {warranty.map((w) => <div key={w.id} className="small">Warranty claim {w.doc_no}{w.claim_ref ? ` · ${w.claim_ref}` : ""}</div>)}
          {!invoices.length && !warranty.length && <p className="small muted">No invoice yet.</p>}
          {msgs.slice(0, 3).map((x) => <div key={x.id} className="small">{x.event.replace(/_/g, " ")} <Status s={x.status} /> <span className="muted">{dt(x.at)}</span></div>)}
          {canEdit && <details className="more" style={{ marginTop: 8 }}><summary className="small">Message the customer, ask for a rating, open a complaint or take a deposit</summary>
            <form action={whatsappAction} style={{ marginTop: 8 }}><input type="hidden" name="job_id" value={id} /><input type="hidden" name="$back" value={back} />
              <div className="row"><div className="field"><label>Message</label><select name="event"><option value="approved">Work approved</option><option value="car_ready">Car ready</option></select></div><button className="btn wa sm shrink">Prepare WhatsApp</button></div></form>
            {["delivered", "invoiced", "closed"].includes(job.status) && <form action={askFeedbackAction} style={{ marginTop: 8 }}><input type="hidden" name="job_id" value={id} /><button className="btn ghost sm">Ask for a rating</button></form>}
            <p><Link className="btn ghost sm" href={`/complaints/new?job=${id}`}>Open a complaint</Link></p>
            {!["closed", "cancelled"].includes(job.status) && can(ctx, "invoices", "create", b) && <p><Link className="btn ghost sm" href={`/billing/advances?job=${id}`}>Take deposit</Link></p>}
          </details>}
        </div>
      </div>


      <div id="parts"><WorkshopPanel ctx={ctx} job={job} lines={lines} m={m} back={back} quick={quick} canAddUsers={can(ctx, "admin", "edit")} /></div>
      {/* On the job card the quotation shows only while extra work waits for the customer (UAT, 2 Dec); it is printed from the quotation screen. */}
      {quotations[0] && ["ready_to_send", "sent", "pending_internal_approval"].includes(quotations[0].status) && <QuotationPanel itemLinks={can(ctx, "stock", "view")} tags={tags} enquiryId={job.enquiry_id} back={back} origin={origin} quotations={quotations} quotationLines={quotationLines} lines={lines}
        canEdit={canEdit && open} canAnswer={canEdit && !["closed", "cancelled"].includes(job.status)} canSeePrices={canSeePrices} discountEdit={discountEdit} open={open} isJob saveBelowLines />}

      <details className="card history no-print"><summary><h2>Approval and status history <span className="small muted">({approvals.length + statusHistory.length})</span></h2></summary>
        <div className="grid2">
          <div><h3>Approvals</h3>
            <table><tbody>{approvals.map((a) => <tr key={a.id}><td>{a.action.replace("_", " ")}</td><td>{a.step_name ?? ""}</td><td>{a.full_name}</td><td className="small muted">{dt(a.at)}</td><td className="small">{a.comment}</td></tr>)}</tbody></table>
            {!approvals.length && <p className="muted small">None.</p>}
          </div>
          <div><h3>Status changes</h3>
            <table><tbody>{statusHistory.map((s) => <tr key={s.id}><td><Status s={s.to_status} /></td><td className="small"><LinkedText text={s.reason} links={tl} /></td><td className="small">{s.full_name ?? "system / customer"}</td><td className="small muted">{dt(s.at)}</td></tr>)}</tbody></table>
          </div>
        </div>
      </details>
      {/* Pickup, drop-off and recovery: listed only when there are runs; Schedule a run is at the top (UAT, 2 Dec). */}
      {jobRuns.length > 0 && (
        <div className="card" id="runs"><h2>Pickup, drop-off and recovery</h2>
          <RunsTable rows={jobRuns} back={`/jobs/${id}#runs`} canEdit={runEdit} prices={canSeePrices} showRef={false} />
        </div>
      )}
      <RecordHistory rows={await docHistory(ctx, "job_card", id)} />
    </>
  );
}
