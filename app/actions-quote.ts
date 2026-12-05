"use server";
import { requireCtx } from "@/lib/session";
import { obj, run, withQ } from "@/lib/action-run";
import { createQuotation, updateLine, updateLinesFromForm, parsePick, addComplaintWork, deferConcern, linkLineToConcern } from "@/lib/services/quote-flow";
import { invalid } from "@/lib/errors";
import { addJobLine, addEnquiryLine } from "@/lib/services/jobs";
import { saveQuotation } from "@/lib/services/quotations";
import { createJobCard } from "@/lib/services/enquiries";

const back = (fd: FormData, fallback = "/") => String(fd.get("$back") || fallback);

/** Enquiry: Create quotation. The enquiry becomes Quotation created and the draft opens. */
export async function createQuotationAction(fd: FormData) {
  const ctx = await requireCtx();
  const enquiryId = String(fd.get("enquiry_id"));
  await run(`/enquiries/${enquiryId}`, async () => {
    const r = await createQuotation(ctx, enquiryId);
    return withQ(`/quotations/${r.id}`, "ok", r.existing ? `Quotation ${r.docNo} opened` : `Quotation ${r.docNo} created. Add the work, then save it`);
  });
}

/** A new line from the empty row at the bottom of the line table: pick the work or part, then qty and price. */
export async function addPickedLineAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  await run(b, async () => {
    // UAT, 3 Dec: changes typed in the other lines (qty, price…) are kept when a line is added, not lost on reload.
    if ([...fd.keys()].some((k) => k.startsWith("ln."))) await updateLinesFromForm(ctx, obj(fd));
    const f = parsePick(obj(fd));
    const r = f.owner_kind === "job" ? await addJobLine(ctx, String(f.owner_id), f) : await addEnquiryLine(ctx, String(f.owner_id), f);
    return withQ(b, "ok", r.belowMargin ? "Line added. Needs manager approval: price below allowed level" : "Line added");
  });
}

/** Quotation: pick a customer complaint and its standard work (service and parts) goes on as lines for it. */
export async function addComplaintWorkAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  await run(b, async () => {
    const n = await addComplaintWork(ctx, String(fd.get("enquiry_id")), String(fd.get("complaint_id") ?? ""));
    return withQ(b, "ok", n ? `${n} line${n === 1 ? "" : "s"} added for the complaint. Change the quantity or price in the table if needed` : "That work is on the quotation already");
  });
}

/** Saves a change made in the line table (qty, price, discount, what it is for) on a line not yet answered. */
export async function updateLineAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  await run(b, async () => {
    const r = await updateLine(ctx, String(fd.get("line_id")), obj(fd));
    const note = r.cancelled.length ? `. Quotation ${r.cancelled.join(", ")} was withdrawn because it listed the old price: save it again and send it` : "";
    return withQ(b, "ok", `Line saved${r.belowMargin ? ". Needs manager approval: price below allowed level" : ""}${note}`);
  });
}

/**
 * Extra work the technician found → "Send to customer": the advisor picks the work or part, it goes on the job as
 * pending, and the revised quotation is saved ready to send. The report closes as quoted.
 */
export async function sendExtraWorkAction(fd: FormData) {
  const ctx = await requireCtx();
  const jobId = String(fd.get("job_id"));
  const b = back(fd, `/jobs/${jobId}`);
  await run(b, async () => {
    const f = parsePick(obj(fd));
    await addJobLine(ctx, jobId, { ...f, owner_kind: "job", owner_id: jobId });
    const q = await saveQuotation(ctx, String(fd.get("enquiry_id")), {});
    const msg = q.status === "pending_internal_approval"
      ? `Added. Revised quotation ${q.docNo} needs manager approval first: ${q.reasons.join("; ")}`
      : `Added. Revised quotation ${q.docNo} is ready: send it to the customer below`;
    return withQ(`/jobs/${jobId}#quote`, "ok", msg);
  });
}

/** Create job card from the quotation screen. Pressing it again opens the job card already made. */
export async function createJobFromQuoteAction(fd: FormData) {
  const ctx = await requireCtx();
  const enquiryId = String(fd.get("enquiry_id"));
  await run(back(fd, `/enquiries/${enquiryId}`), async () => {
    const r = await createJobCard(ctx, enquiryId, obj(fd));
    if (r.existing) return withQ(`/jobs/${r.id}`, "ok", `Job card ${r.docNo} was already created from this quotation`);
    return withQ(`/jobs/${r.id}`, "ok", `Job card ${r.docNo} created with the approved work${r.backOrdered ? ". A part is back-ordered" : ""}. Check the car in when it arrives`);
  });
}

/** Out of stock on the job card: ask the branch that has the part for a transfer, linked to the job line. */
export async function requestPartFromBranchAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  await run(b, async () => {
    const { requestPartFromBranch } = await import("@/lib/services/part-sourcing");
    const r = await requestPartFromBranch(ctx, String(fd.get("line_id")), String(fd.get("from_branch_id")));
    return withQ(b, "ok", r.status === "approved"
      ? `Transfer ${r.docNo} approved. The other branch sends the part; once it is received here it is issued to this job`
      : `Transfer ${r.docNo} requested. The other branch is notified; once the part is received here it is issued to this job`);
  });
}

/** No branch has the part: raise the purchase order from the job card. Above the limit it goes to head office. */
export async function orderPartAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  await run(b, async () => {
    const { orderPartForLine } = await import("@/lib/services/part-sourcing");
    const r = await orderPartForLine(ctx, String(fd.get("line_id")), obj(fd));
    if (r.status === "draft") return withQ(b, "ok", `Purchase order ${r.docNo} made as a draft: there is no known cost for this part, so Procurement puts in the price and submits it`);
    return withQ(b, "ok", r.status === "approved"
      ? `Purchase order ${r.docNo} raised and approved. Send it to the supplier; when the part is received it is issued to this job`
      : r.headOffice
        ? `Purchase order ${r.docNo} is above the branch limit, so it went to head office (Procurement) for approval`
        : `Purchase order ${r.docNo} raised and waiting for approval`);
  });
}

/** Quotation: the customer is not addressing a concern on this visit (or it is brought back). */
export async function deferConcernAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  const on = fd.get("on") === "1";
  await run(b, async () => {
    const name = await deferConcern(ctx, String(fd.get("enquiry_id")), String(fd.get("concern") ?? ""), on);
    return withQ(b, "ok", on ? `"${name}" put off to a later visit. It stays on the enquiry` : `"${name}" is back on this visit: add the work for it`);
  });
}

/** Third UAT report, 3 Dec: link an existing quoted line to a customer concern that has no work (older unlinked lines). */
export async function linkConcernAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  const concern = String(fd.get("concern") ?? "").trim();
  await run(b, async () => {
    const lineId = String(fd.get("line_id") ?? "");
    if (!lineId) throw invalid("Choose the line that does this work.");
    await linkLineToConcern(ctx, String(fd.get("enquiry_id")), lineId, concern);
    return withQ(b, "ok", `Linked to "${concern}"`);
  });
}

/** Client, 5 Dec: a purchase order raised from the job card's side panel, for the lines ticked there. */
export async function raiseJobPoAction(fd: FormData) {
  const ctx = await requireCtx();
  const jobId = String(fd.get("job_id"));
  const b = back(fd, `/jobs/${jobId}`);
  await run(b, async () => {
    const { raiseJobPo } = await import("@/lib/services/job-po");
    const r = await raiseJobPo(ctx, jobId, obj(fd), fd.get("save") === "1");
    if (r.noCost) return withQ(b, "ok", `Purchase order ${r.docNo} made as a draft: a line has no cost yet, so put in the price on the order and save it`);
    return withQ(b, "ok", r.status === "draft" ? `Purchase order ${r.docNo} saved as a draft. Open it from the line to finish and place it`
      : r.status === "approved" ? `Purchase order ${r.docNo} placed. Its status shows on the job lines; when the goods arrive they are kept for this job`
        : r.headOffice ? `Purchase order ${r.docNo} is above the branch limit, so it went to head office (Procurement) for approval`
          : `Purchase order ${r.docNo} raised and waiting for approval`);
  });
}

/** Client, 5 Dec: a transfer for a job's part received from the job card's Parts panel (the whole dispatched quantity). */
export async function receiveJobTransferAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = back(fd);
  await run(b, async () => {
    const { receiveTransfer } = await import("@/lib/services/stock-ops");
    await receiveTransfer(ctx, String(fd.get("transfer_id")), {}, {});
    return withQ(b, "ok", "Transfer received: the part is in stock here and kept for this job. Now issue it to the job");
  });
}
