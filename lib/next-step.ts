/**
 * The "Next step" box for work that is waiting on a quotation, shared by the enquiry (the first quotation)
 * and the job card (extra work found later). It follows the quotation itself, so the user is never told to
 * wait for the customer when nothing has been sent, or to send a quotation that a manager turned down.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

export type StepLink = { href: string; text: string; ghost?: boolean; /** Submits this form on the page instead of following href. */ form?: string };
export type QuoteStep = { title: string; hint: string; links: StepLink[] };

/** Quotation states in which the quotation is still being worked on or waiting for an answer. */
export const OPEN_QUOTE = ["draft", "pending_internal_approval", "ready_to_send", "sent"];

export function quoteStep(o: {
  q?: Row | null; quoteLines: Row[]; pending: { id: string; description: string }[];
  approvals: Row[]; canEdit: boolean; canApprove: boolean; isJob: boolean; canSave: boolean;
}): QuoteStep | null {
  const { q, pending } = o;
  if (!pending.length) return null;
  const names = pending.map((l) => l.description).join(", ");
  const advisor = " A branch user (service advisor) does this step.";
  const onQuote = !!q && OPEN_QUOTE.includes(q.status)
    && pending.every((l) => o.quoteLines.some((ql) => ql.job_line_id === l.id && ql.decision === "pending"));
  if (!onQuote) {
    if (!o.canSave) return null;
    const expired = q?.status === "expired" ? ` ${q.doc_no} expired without an answer, so a new quotation is needed.` : "";
    return {
      title: o.isJob ? "Quote the extra work" : "Save the quotation",
      // No Save button up here (UAT, 2 Dec): it is under the lines, where the prices are checked.
      hint: `Not quoted yet: ${names}.${expired} Check the lines and prices below, then press ${o.isJob ? "Save and quote the extra work" : "Save quotation"} under them so it can go to the customer.${o.canEdit ? "" : advisor}`,
      links: [],
    };
  }
  if (q!.status === "pending_internal_approval") {
    return {
      title: "Waiting for manager approval",
      hint: `${q!.doc_no} has a discount or a price below the allowed level, so a manager must approve it before it goes to the customer.`
        + " The Admin (or the branch manager) approves it under Approvals. Ask them if the customer is waiting.",
      links: o.canApprove ? [{ href: "/approvals", text: "Open Approvals" }] : [],
    };
  }
  if (q!.status === "draft") {
    // A draft only comes back from the manager: rejected or sent back with a reason.
    const last = [...o.approvals].reverse().find((a) => ["rejected", "sent_back"].includes(a.action));
    const who = last?.full_name ? ` ${last.full_name}` : " The manager";
    const why = last?.comment ? `: "${last.comment}"` : "";
    return {
      title: "Change the quotation and save it again",
      hint: `${who.trim()} did not approve ${q!.doc_no}${why}. Change the discount or the price, then save the quotation again.${o.canEdit ? "" : advisor}`,
      links: o.canEdit ? [{ href: "#save-quote", text: "Go to the lines", ghost: true }] : [],
    };
  }
  if (q!.status === "ready_to_send") {
    return {
      title: o.isJob ? "Send the extra work to the customer" : "Send the quotation",
      hint: `${q!.doc_no} is ready. Send it on WhatsApp. If the customer is here or on the phone, record their answer straight away.${o.canEdit ? "" : advisor}`,
      links: o.canEdit ? [{ href: "#quote", form: "send-quote", text: "Send on WhatsApp" }, { href: "#record-answer", text: "Customer is here: record answer", ghost: true }] : [],
    };
  }
  return {
    title: "Wait for the customer's answer",
    hint: `${q!.doc_no} was sent (${names}). The answer appears here by itself when the customer uses the link. If they answer in person, by phone or with a WhatsApp reply, record it.`,
    links: o.canEdit ? [{ href: "#record-answer", text: "Record the answer" }] : [],
  };
}
