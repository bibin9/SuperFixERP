"use server";
import { withParty } from "@/lib/services/party-link";
import { cookies, headers } from "next/headers";
import { requireCtx } from "@/lib/session";
import { obj, keyed, run, withQ } from "@/lib/action-run";
import * as bl from "@/lib/services/billing";
import * as bm from "@/lib/services/billing-more";
import * as bq from "@/lib/services/billing-quick";
import { prepareMessage } from "@/lib/services/messaging";
import { notFound } from "@/lib/errors";

const back = (fd: FormData, fallback = "/") => String(fd.get("$back") || fallback);
const pay = (f: Record<string, string>): bl.PayIn => ({
  method: f.method, amount: f.amount, reference: f.reference, cheque_no: f.cheque_no, cheque_bank: f.cheque_bank, cheque_date: f.cheque_date || undefined, idempotency_key: f.idempotency_key,
  card_type: f.card_type, card_last4: f.card_last4, into_account_id: f.into_account_id,
});
/** Client, 5 Dec: the extra lines of a split payment (p2_*, p3_* …); a line left without an amount is ignored. */
const splitLines = (f: Record<string, string>) => {
  const out: Omit<bl.PayIn, "idempotency_key">[] = [];
  for (let n = 2; n <= 5; n++) {
    const g = (k: string) => f[`p${n}_${k}`];
    if (!g("method") || !String(g("amount") ?? "").trim()) continue;
    out.push({ method: g("method"), amount: g("amount"), reference: g("reference"), cheque_no: g("cheque_no"), cheque_bank: g("cheque_bank"), cheque_date: g("cheque_date") || undefined,
      card_type: g("card_type"), card_last4: g("card_last4"), into_account_id: g("into_account_id") });
  }
  return out;
};
const origin = async () => {
  const h = await headers();
  const host = (h.get("host") ?? "localhost:3000").replace(/[^a-zA-Z0-9.:-]/g, "");
  return `${h.get("x-forwarded-proto") === "https" ? "https" : "http"}://${host}`;
};

// ---------- invoices ----------
/** Line changes typed on the invoice form: qty.<line>, price.<line>, disc.<line>, and new_* for one added line. */
function invoiceEdits(fd: FormData) {
  const edits: Record<string, bq.LineEdit> = {};
  for (const [k, v] of fd.entries()) {
    const m = /^(qty|price|disc)\.([0-9a-f-]{36})$/.exec(k);
    if (m) (edits[m[2]] ??= {})[m[1] as keyof bq.LineEdit] = String(v);
  }
  // UAT, 3 Dec: a discount on the whole total is shared over the lines being billed, in proportion to their amounts.
  const total = String(fd.get("total_discount") ?? "").trim();
  if (total && Number(total) !== 0) {
    const ids = fd.getAll("line_id").map(String);
    const share = bq.spreadDiscount(ids.map((id) => ({ id, qty: edits[id]?.qty ?? "0", price: edits[id]?.price ?? "0", disc: edits[id]?.disc ?? "0" })), total);
    for (const [id, d] of Object.entries(share)) (edits[id] ??= {}).disc = d;
  }
  const g = (n: string) => String(fd.get(`new_${n}`) ?? "");
  const add: bq.NewLine = { line_type: g("line_type"), service_id: g("service_id"), item_id: g("item_id"), description: g("description"), qty: g("qty"), unit_price: g("unit_price"), discount_amount: g("discount_amount") };
  return { edits, add };
}

export async function saveInvoiceLinesAction(fd: FormData) {
  const ctx = await requireCtx();
  const jobId = String(fd.get("job_id"));
  await run(`/jobs/${jobId}/invoice`, async () => {
    const { edits, add } = invoiceEdits(fd);
    const r = await bq.reviseAtBilling(ctx, jobId, edits, add);
    return `/jobs/${jobId}/invoice?ok=${encodeURIComponent(r.changed ? "Changes saved. Check the totals, then post the invoice." : "Nothing was changed.")}`;
  });
}

/** What was typed on the quick job form, kept for a few minutes so an error does not lose it. */
const QUICK_DRAFT = "sf_quick_draft";

export async function quickJobAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const jar = await cookies();
  const draft = JSON.stringify(Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && v !== "" && !k.startsWith("$") && k !== "idempotency_key")));
  // On an error the user stays on this customer's filled form, with the message at the top.
  await run(`/billing/quick?customer=${encodeURIComponent(f.customer_id ?? "")}`, async () => {
    jar.set(QUICK_DRAFT, draft.length < 3500 ? draft : "{}", { httpOnly: true, sameSite: "lax", path: "/billing/quick", maxAge: 600 });
    const lines: bq.NewLine[] = [];
    for (let i = 0; i < 30; i++) {
      const g = (n: string) => String(fd.get(`l${i}_${n}`) ?? "");
      // Simple Quick job (UAT, 3 Dec): one search per line (svc:… or item:…), or the work or part just typed with its price.
      const pickV = g("pick"), typed = g("description").trim();
      if (pickV.startsWith("svc:")) lines.push({ line_type: "labour", service_id: pickV.slice(4), item_id: "", description: "", qty: g("qty"), unit_price: g("unit_price"), discount_amount: g("discount_amount") });
      else if (pickV.startsWith("item:")) lines.push({ line_type: "part", service_id: "", item_id: pickV.slice(5), description: "", qty: g("qty"), unit_price: g("unit_price"), discount_amount: g("discount_amount") });
      else if (typed) lines.push({ line_type: "outside", service_id: "", item_id: "", description: typed, qty: g("qty"), unit_price: g("unit_price"), discount_amount: g("discount_amount") });
      else if (g("line_type")) lines.push({ line_type: g("line_type"), service_id: g("service_id"), item_id: g("item_id"), description: g("description"), qty: g("qty"), unit_price: g("unit_price"), discount_amount: g("discount_amount") });
    }
    const r = await bq.postQuickInvoice(ctx, {
      customer_id: f.customer_id, vehicle_id: f.vehicle_id, odometer_in: f.odometer_in, notes: f.notes, lines,
      pay_method: f.method, pay_amount: f.amount, pay_full: f.pay === "full", ...(f.pay === "later" ? { pay_amount: "" } : {}), pay_reference: f.reference, pay_into: f.into_account_id, handed_over: f.handed_over === "on", idempotency_key: f.idempotency_key,
    });
    jar.delete({ name: QUICK_DRAFT, path: "/billing/quick" });
    return `/invoices/${r.invoiceId}?ok=${encodeURIComponent(`Quick job done: invoice ${r.docNo} posted`)}`;
  });
}

export async function postInvoiceAction(fd: FormData) {
  const ctx = await requireCtx();
  const jobId = String(fd.get("job_id"));
  const billTo = String(fd.get("bill_to") || "customer") as bl.InvoiceOptions["billTo"];
  await run(`/jobs/${jobId}/invoice`, async () => {
    // Changes typed in the lines are saved first; the user then sees the new totals before posting.
    const { edits, add } = invoiceEdits(fd);
    if (Object.keys(edits).length || add.service_id || add.item_id || add.description) {
      const ch = await bq.reviseAtBilling(ctx, jobId, edits, add);
      if (ch.changed) return `/jobs/${jobId}/invoice?ok=${encodeURIComponent("Your changes are saved. Check the new totals, then post the invoice.")}`;
    }
    const r = await bl.postInvoice(ctx, jobId, String(fd.get("idempotency_key")), {
      lineIds: fd.getAll("line_id").map(String), billTo, fleetCustomerId: String(fd.get("fleet_customer_id") || "") || null,
      claimRef: String(fd.get("claim_ref") || "") || null, notes: String(fd.get("notes") || "") || null,
    });
    if (r.kind === "warranty") return `/jobs/${jobId}?ok=${encodeURIComponent(`Warranty claim ${r.docNo} recorded`)}`;
    return withParty(ctx, `/invoices/${r.id}?ok=${encodeURIComponent(`Invoice ${r.docNo} posted`)}`, { invoice: r.id });
  });
}

export async function receiptAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  // Client, 5 Dec: taken from the job card's Take payment popup, the user goes back to the job card.
  const fromJob = String(fd.get("$back") ?? "");
  const back = fromJob.startsWith("/jobs/") ? fromJob : `/invoices/${f.invoice_id}`;
  const more = splitLines(f);
  await run(back, async () => {
    if (more.length) {
      const s = await bl.recordSplitReceipt(ctx, { invoice_id: f.invoice_id, idempotency_key: f.idempotency_key, parts: [pay(f), ...more] });
      const list = s.receipts.map((r) => `${r.docNo} (AED ${r.amount})`).join(", ");
      return withParty(ctx, withQ(back.split("#")[0], "ok", `Split payment posted: receipts ${list}${Number(s.onAccount) > 0 ? `; AED ${s.onAccount} kept on the customer's account` : ""}`), { invoice: f.invoice_id });
    }
    const r = await bl.recordReceipt(ctx, { ...pay(f), invoice_id: f.invoice_id });
    if (back !== `/invoices/${f.invoice_id}`) return withParty(ctx, withQ(back.split("#")[0], "ok", `Receipt ${r.docNo} posted${Number(r.onAccount) > 0 ? `; AED ${r.onAccount} kept on the customer's account` : ""}`), { invoice: f.invoice_id });
    return withParty(ctx, `/invoices/${f.invoice_id}?ok=${encodeURIComponent(`Receipt ${r.docNo} posted${Number(r.onAccount) > 0 ? `; AED ${r.onAccount} kept on the customer's account` : ""}`)}`, { invoice: f.invoice_id });
  });
}

export async function applyAdvanceAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("invoice_id"));
  await run(`/invoices/${id}`, () => bl.applyAdvance(ctx, id, String(fd.get("advance_id")), String(fd.get("amount") ?? "")), "Advance applied");
}

export async function invoiceWhatsappAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("invoice_id"));
  await run(`/invoices/${id}`, async () => {
    const { invoice: i } = await bl.getInvoice(ctx, id);
    if (!i.job_card_id) throw notFound("A single job card for this invoice (combined invoices are sent from the customer's page)");
    const msg = await prepareMessage(ctx, { jobId: i.job_card_id }, "invoice", {
      doc_no: i.doc_no, amount: Number(i.grand_total).toFixed(2), open: Number(i.open_amount).toFixed(2), link: `${await origin()}/i/${i.share_token}`,
    });
    return withQ(`/invoices/${id}`, "msg", msg.id);
  });
}

export async function combinedInvoiceAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const jobs = fd.getAll("job").map(String);
  await run(back(fd, "/invoices/combined"), async () => {
    const r = await bl.postCombinedInvoice(ctx, f.customer_id, jobs, f.idempotency_key, f.notes);
    return withParty(ctx, withQ(`/invoices/${r.id}`, "ok", `Combined invoice ${r.docNo} posted for ${jobs.length} job cards`), { customer: f.customer_id });
  });
}

// ---------- advances ----------
export async function advanceAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  await run(back(fd, "/billing/advances"), async () => {
    const r = await bl.recordAdvance(ctx, { ...pay(f), customer_id: f.customer_id, job_card_id: f.job_card_id || null });
    return withParty(ctx, withQ(back(fd, "/billing/advances"), "ok", `Advance ${r.docNo} received${Number(r.vat) > 0 ? ` (VAT AED ${r.vat} included)` : ""}`), { customer: f.customer_id });
  });
}

export async function refundAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  await run(back(fd, "/billing/advances"), async () => {
    const r = await bl.refundAdvance(ctx, { advance_id: f.advance_id, amount: f.amount, method: f.method, reference: f.reference, reason: f.reason, idempotency_key: f.idempotency_key });
    return withParty(ctx, withQ(back(fd, "/billing/advances"), "ok", `Refund ${r.docNo} paid${Number(r.vat) > 0 ? ` (VAT AED ${r.vat} reversed)` : ""}`), { advance: f.advance_id });
  });
}

// ---------- cheques ----------
export async function chequeAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("receipt_id"));
  const step = String(fd.get("step"));
  await run(back(fd, "/billing/cheques"), () => step === "clear" ? bl.clearCheque(ctx, id) : bl.bounceCheque(ctx, id, String(fd.get("note") ?? "")),
    step === "clear" ? "Cheque cleared into the bank" : "Cheque recorded as returned; the invoice is open again");
}

// ---------- credit notes ----------
export async function creditNoteAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("invoice_id"));
  const qty = keyed(fd, "qty"), amount = keyed(fd, "amount"), action = keyed(fd, "stock");
  await run(`/invoices/${id}/credit-note`, async () => {
    const lines = Object.keys({ ...qty, ...amount }).map((k) => ({ invoice_line_id: k, qty: qty[k], amount: amount[k], stock_action: action[k] }));
    const r = await bm.createCreditNote(ctx, id, { reason: String(fd.get("reason") ?? ""), note: String(fd.get("note") ?? ""), lines });
    return withParty(ctx, `/billing/credit-notes/${r.id}?ok=${encodeURIComponent(r.status === "posted" ? "Credit note posted" : "Credit note sent to the branch manager for approval")}`, { invoice: id });
  });
}

// ---------- release ----------
export async function creditReleaseAction(fd: FormData) {
  const ctx = await requireCtx();
  const jobId = String(fd.get("job_id"));
  await run(`/jobs/${jobId}`, () => bl.recordCreditRelease(ctx, jobId, String(fd.get("reason") ?? "")), "Car released on credit; it can be handed over now");
}

// ---------- cash closing ----------
export async function cashCloseAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  await run("/billing/cash", async () => {
    const r = await bm.submitCashClose(ctx, { opening_float: f.opening_float, handed_over: f.handed_over, card_batch_total: f.card_batch_total, note: f.note, counts: keyed(fd, "count") });
    return withQ("/billing/cash", "ok", Number(r.variance) === 0 ? "Cash closed and balanced" : `Cash closed, AED ${r.variance} difference sent to the manager`);
  });
}
export async function cashSignOffAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/billing/cash", () => bm.signOffCash(ctx, String(fd.get("id")), String(fd.get("note") ?? "")), "Cash signed off");
}

// ---------- counter sale ----------
export async function counterSaleAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const ids = fd.getAll("item_id").map(String), qtys = fd.getAll("qty").map(String), prices = fd.getAll("price").map(String), discs = fd.getAll("discount").map(String);
  const lines = ids.map((item_id, i) => ({ item_id, qty: qtys[i], price: prices[i], discount: discs[i] })).filter((l) => l.item_id);
  const backTo = `/billing/counter-sale${f.customer_id ? `?customer=${encodeURIComponent(f.customer_id)}` : ""}`;
  await run(backTo, async () => {
    const r = await bm.postCounterSale(ctx, {
      customer_id: f.customer_id || null, bill_to_name: f.bill_to_name, lines, idempotency_key: f.idempotency_key,
      payment: f.pay_now === "on" ? { ...pay(f), idempotency_key: f.idempotency_key } : null,
    });
    return `/invoices/${r.id}?ok=${encodeURIComponent(`Counter sale ${r.docNo} posted`)}`;
  });
}

