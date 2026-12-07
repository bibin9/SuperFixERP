"use server";
import { withParty } from "@/lib/services/party-link";
import { requireCtx } from "@/lib/session";
import { canAnywhere } from "@/lib/access";
import { obj, keyed, run, withQ } from "@/lib/action-run";
import * as so from "@/lib/services/stock-ops";
import * as pu from "@/lib/services/purchasing";
import * as ws from "@/lib/services/workshop";
import { act, adminDecideTransfer } from "@/lib/services/workflow";

const back = (fd: FormData, fallback = "/") => String(fd.get("$back") || fallback);
const lines = (fd: FormData, fields: string[]) => {
  const cols = fields.map((f) => fd.getAll(f).map(String));
  return cols[0].map((_, i) => Object.fromEntries(fields.map((f, k) => [f, cols[k][i]])));
};

// ---------- transfers ----------
export async function requestTransferAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(back(fd, "/stock/transfers"), async () => {
    const t = await so.requestTransfer(ctx, { from_branch_id: String(fd.get("from_branch_id")), note: String(fd.get("note") ?? ""), lines: lines(fd, ["item_id", "qty"]) as { item_id: string; qty: string }[] });
    return `/stock/transfers/${t.id}?ok=${encodeURIComponent(`${t.docNo} ${t.status === "approved" ? "approved" : "sent to the supplying branch for approval"}`)}`;
  });
}
export async function transferStepAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("id"));
  const step = String(fd.get("step"));
  await run(`/stock/transfers/${id}`, async () => {
    if (step === "dispatch") await so.dispatchTransfer(ctx, id);
    else if (step === "receive") await so.receiveTransfer(ctx, id, keyed(fd, "recv"), keyed(fd, "why"));
    else if (step === "cancel") await so.cancelTransfer(ctx, id, String(fd.get("reason") ?? ""));
  }, step === "dispatch" ? "Dispatched" : step === "receive" ? "Received into stock" : "Cancelled");
}
/** Client, 4 Dec: approve or reject a waiting transfer order on the order itself (the approver, or the Admin). */
export async function transferDecideAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("id"));
  const action = fd.get("decision") === "rejected" ? "rejected" : "approved";
  const comment = String(fd.get("comment") ?? "");
  await run(`/stock/transfers/${id}`, async () => {
    if (fd.get("as") === "admin") await adminDecideTransfer(ctx, id, action, comment);
    else await act(ctx, String(fd.get("task_id")), action, comment);
  }, action === "approved" ? "Approved: the parts are set aside at the supplying branch" : "Rejected");
}
export async function requestFromBranchAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/planning", async () => {
    const t = await so.requestFromBranch(ctx, String(fd.get("commitment_id")), String(fd.get("from_branch_id")));
    return `/stock/planning?ok=${encodeURIComponent(`Transfer ${t.docNo} requested`)}`;
  });
}
export async function raisePoAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/planning", async () => {
    const po = await pu.raisePoForBackOrder(ctx, String(fd.get("commitment_id")), String(fd.get("supplier_id") || "") || undefined);
    return `/purchasing/${po.id}?ok=${encodeURIComponent(`Draft ${po.docNo} created. Check the price and submit it.`)}`;
  });
}
export async function expectedDateAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/planning", () => so.setExpectedDate(ctx, String(fd.get("commitment_id")), String(fd.get("expected_date"))), "Expected date saved");
}
export async function partRequestCloseAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(back(fd, "/stock/queue"), () => so.closePartRequest(ctx, String(fd.get("id")), String(fd.get("status")) === "issued" ? "issued" : "cancelled"), "Updated");
}

/** Outcome of a part request that will not be handed out now (UAT, 3 Dec): not required this visit, or follow up separately. */
export async function partRequestDecideAction(fd: FormData) {
  const ctx = await requireCtx();
  const o = String(fd.get("outcome"));
  const outcome = o === "follow_up" ? "follow_up" : o === "follow_up_done" ? "follow_up_done" : "not_needed";
  const msg = outcome === "follow_up" ? "Kept for a follow-up. It is listed under Follow up separately with your name." : outcome === "follow_up_done" ? "Follow-up marked done" : "Marked as not required on this visit";
  await run(back(fd, "/stock/queue"), () => ws.decidePartRequest(ctx, String(fd.get("id")), outcome, String(fd.get("note") ?? "")), msg);
}

// ---------- adjustments and counts ----------
export async function adjustmentAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/adjustments", async () => {
    const ls = lines(fd, ["item_id", "qty_change"]) as { item_id: string; qty_change: string }[];
    const a = await so.createAdjustment(ctx, { reason: String(fd.get("reason")), note: String(fd.get("note") ?? ""), lines: ls });
    const items = [...new Set(ls.map((l) => l.item_id).filter(Boolean))];
    return withParty(ctx, `/stock/adjustments?ok=${encodeURIComponent(a.status === "approved" ? `${a.docNo} posted` : `${a.docNo} sent to the branch manager for approval`)}`, { item: items.length === 1 ? items[0] : null });
  });
}
export async function startCountAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/adjustments", async () => { const c = await so.startCount(ctx, String(fd.get("category") ?? "")); return `/stock/counts/${c.id}`; });
}
export async function countAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("id"));
  const submit = fd.get("submit") === "1";
  await run(`/stock/counts/${id}`, async () => {
    const r = await so.saveCountLines(ctx, id, keyed(fd, "qty"), submit);
    if (!submit) return `/stock/counts/${id}?ok=Saved`;
    return `/stock/counts/${id}?ok=${encodeURIComponent(r.status === "no_difference" ? "Submitted: no differences" : `Submitted: differences sent for approval as ${r.adjustment}`)}`;
  });
}

// ---------- purchasing ----------
export async function createPoAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/purchasing", async () => { const po = await pu.createPo(ctx, obj(fd)); return `/purchasing/${po.id}`; });
}
/**
 * Client, 4 Dec: the new purchase order form works like the transfer order form: supplier and every line at once.
 * "Save order" makes it ready (or sends it for approval); "Create and add lines" keeps it as a draft and opens it, as it always did.
 */
export async function createPoWithLinesAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/purchasing?new=1#new-po", async () => {
    const save = String(fd.get("save_as") ?? "save") !== "draft";
    const po = await pu.createPoWithLines(ctx, obj(fd), lines(fd, ["item_id", "description", "qty", "unit_price", "vat_code"]), save);
    if (!po.lines || !save) return `/purchasing/${po.id}${po.lines ? `?ok=${encodeURIComponent(`${po.docNo} saved as a draft`)}` : ""}`;
    const msg = po.status === "approved" ? `${po.docNo} saved: ready to send to the supplier. Receive into stock now, or keep it as pending receipt.`
      : po.status === "pending_approval" ? `${po.docNo} sent for approval` : `${po.docNo} saved as a draft`;
    return `/purchasing/${po.id}?ok=${encodeURIComponent(msg)}`;
  });
}
/** Client, 4 Dec: an advance to the supplier against this purchase order. */
export async function poAdvanceAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("po_id"));
  const f = obj(fd);
  await run(`/purchasing/${id}#money`, async () => {
    // Client, 7 Dec: "ba:<bank account>" or "acct:<any bank or cash ledger>" (bank_account_id still accepted as before).
    const from = String(f.paid_from ?? "");
    const bankAcc = from.startsWith("ba:") ? from.slice(3) : f.bank_account_id;
    const ledger = from.startsWith("acct:") ? from.slice(5) : undefined;
    const r = await pu.payPoAdvance(ctx, id, { method: f.method, bank_account_id: bankAcc, paid_from_account_id: ledger, amount: f.amount, reference: f.reference, cheque_no: f.cheque_no, cheque_date: f.cheque_date, idempotency_key: f.idempotency_key, doc_date: f.doc_date });
    return withQ(`/purchasing/${id}#money`, "ok", r.duplicate ? `Advance ${r.docNo} was already recorded` : `Advance ${r.docNo} paid to the supplier against this order`);
  });
}
export async function poLineAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("po_id"));
  await run(`/purchasing/${id}`, async () => {
    if (fd.get("remove")) { await pu.removePoLine(ctx, String(fd.get("remove"))); return `/purchasing/${id}?ok=Line+removed`; }
    else if (fd.get("save")) { await pu.updatePoLines(ctx, id, obj(fd)); return `/purchasing/${id}?ok=Changes saved`; }
    else if (fd.get("update")) { await pu.updatePoLine(ctx, String(fd.get("update")), obj(fd)); return `/purchasing/${id}?ok=Line saved`; }
    else { await pu.addPoLine(ctx, id, obj(fd)); return `/purchasing/${id}?ok=Line+added`; }
  });
}
/**
 * Save order (UAT, 3 Dec: "unable to save purchase order"). Its own action: a button with a formAction function
 * cannot also carry name="step" (React drops it), so the old Submit button sent no step and did nothing.
 */
export async function poSaveOrderAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("po_id"));
  // UAT, 4 Dec: the order can be finished from the job card's popup; the user then stays on the job card.
  const stay = String(fd.get("$back") || "");
  await run(stay || `/purchasing/${id}`, async () => {
    await pu.updatePoLines(ctx, id, obj(fd));
    const s = await pu.submitPo(ctx, id);
    if (stay) return withQ(stay, "ok", s === "approved" ? "Purchase order saved: ready to send to the supplier and to receive" : "Purchase order sent for approval");
    return `/purchasing/${id}?ok=${s === "approved" ? encodeURIComponent("Order saved: ready to send to the supplier and to receive") : "Sent+for+approval"}`;
  });
}
/** Client list, 4 Dec: the customs Import Declaration Number on a purchase order from abroad. */
export async function poImportDeclarationAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("po_id"));
  await run(`/purchasing/${id}`, async () => {
    await pu.setPoImportDeclaration(ctx, id, fd.get("import_declaration_no"));
    return `/purchasing/${id}?ok=${encodeURIComponent("Import Declaration Number saved")}`;
  });
}
export async function poStepAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("po_id"));
  const step = String(fd.get("step"));
  const stay = String(fd.get("$back") || "");
  await run(stay || `/purchasing/${id}`, async () => {
    if (step === "submit") await pu.updatePoLines(ctx, id, obj(fd));
    if (step === "submit") { const s = await pu.submitPo(ctx, id); return `/purchasing/${id}?ok=${s === "approved" ? encodeURIComponent("Order saved: ready to send to the supplier and to receive") : "Sent for approval"}`; }
    if (step === "cancel") await pu.cancelPo(ctx, id);
    if (step === "return") { const r = await pu.returnToSupplier(ctx, String(fd.get("grn_id")), { reason: String(fd.get("reason") ?? ""), note: String(fd.get("note") ?? ""), qty: keyed(fd, "rq") }); return `/purchasing/${id}?ok=${encodeURIComponent(`${r.docNo}: parts returned to the supplier`)}`; }
    if (step === "receive" && stay) { const g = await pu.receiveGoods(ctx, id, { delivery_note: String(fd.get("delivery_note") ?? ""), qty: keyed(fd, "qty"), request_key: String(fd.get("request_key") ?? "") || undefined }); return withQ(stay, "ok", `${g.docNo}: part received and kept for this job. Issue it from the line`); }
    if (step === "receive") { const g = await pu.receiveGoods(ctx, id, { delivery_note: String(fd.get("delivery_note") ?? ""), qty: keyed(fd, "qty"), damaged: keyed(fd, "damaged"), dot: keyed(fd, "dot"), request_key: String(fd.get("request_key") ?? "") || undefined, received_date: String(fd.get("received_date") ?? "") || undefined }); return `/purchasing/${id}?ok=${encodeURIComponent(`${g.docNo} received into stock`)}`; }
    if (step === "date") { await pu.setPoDate(ctx, id, String(fd.get("doc_date") ?? "")); return `/purchasing/${id}?ok=${encodeURIComponent("Order date saved")}`; }
  }, step === "cancel" ? "Cancelled" : undefined);
}
export async function billAction(fd: FormData) {
  const ctx = await requireCtx();
  const sup = String(fd.get("supplier_id"));
  await run(`/purchasing/bills/new?supplier_id=${sup}`, async () => {
    const recv = keyed(fd, "bq");
    const price = keyed(fd, "bp");
    const ls: { grn_line_id?: string; description?: string; expense_type?: string; qty: string; unit_price: string; vat_code?: string }[] =
      Object.keys(recv).filter((k) => recv[k]).map((k) => ({ grn_line_id: k, qty: recv[k], unit_price: price[k] }));
    for (const x of lines(fd, ["x_description", "x_expense_type", "x_qty", "x_unit_price", "x_vat_code"])) {
      if (x.x_description) ls.push({ description: x.x_description, expense_type: x.x_expense_type, qty: x.x_qty || "1", unit_price: x.x_unit_price, vat_code: x.x_vat_code });
    }
    const b = await pu.createBill(ctx, { supplier_id: sup, supplier_invoice_no: String(fd.get("supplier_invoice_no")), invoice_date: String(fd.get("invoice_date")), lines: ls, import_declaration_no: String(fd.get("import_declaration_no") ?? "") });
    return withParty(ctx, `/purchasing/bills/${b.id}?ok=${encodeURIComponent(b.match === "mismatch" ? `${b.docNo} does not match the order or receipt; sent to the accountant` : `${b.docNo} posted`)}`, { supplier: sup });
  });
}
export async function pettyCashAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/purchasing/petty-cash", async () => {
    if (fd.get("kind") === "top_up") { await pu.pettyCashTopUp(ctx, fd.get("amount"), fd.get("note")); return "/purchasing/petty-cash?ok=Topped%20up"; }
    const f = fd.get("photo");
    const photo = f instanceof File && f.size ? { name: f.name, type: f.type, bytes: Buffer.from(await f.arrayBuffer()) } : null;
    const r = await pu.pettyCashSpend(ctx, obj(fd), photo);
    return `/purchasing/petty-cash?ok=${encodeURIComponent(`${r.docNo} recorded`)}`;
  });
}

export async function directPurchaseAction(fd: FormData) {
  const ctx = await requireCtx();
  const job = String(fd.get("job_id") || "");
  await run(`/purchasing/direct${job ? `?job=${job}` : ""}`, async () => {
    const f = fd.get("photo");
    const photo = f instanceof File && f.size ? { name: f.name, type: f.type, bytes: Buffer.from(await f.arrayBuffer()) } : null;
    const r = await pu.directPurchase(ctx, obj(fd), photo);
    return `/purchasing/direct?ok=${encodeURIComponent(`${r.docNo} recorded on job ${r.job}`)}`;
  });
}

export async function reorderPoAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/reorder", async () => {
    const po = await pu.raiseReorderPo(ctx, String(fd.get("item_id")), fd.get("qty"), String(fd.get("supplier_id") || "") || undefined);
    return `/purchasing/${po.id}?ok=${encodeURIComponent(`${po.docNo} created as a draft. Check the price and submit it.`)}`;
  });
}

export async function reorderTransferAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/reorder", async () => {
    const t = await so.requestTransfer(ctx, { from_branch_id: String(fd.get("from_branch_id")), note: "Reorder: stock at or below the reorder level", lines: [{ item_id: String(fd.get("item_id")), qty: fd.get("qty") }] });
    return `/stock/reorder?ok=${encodeURIComponent(`Transfer ${t.docNo} requested`)}`;
  });
}

export async function reorderLevelAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock/reorder?all=1", () => so.setReorder(ctx, String(fd.get("item_id")), fd.get("reorder_level"), fd.get("reorder_qty")), "Reorder level saved");
}

// ---------- workshop ----------
export async function assignAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(back(fd), () => ws.setAssignments(ctx, String(fd.get("line_id")), fd.getAll("technician_id").map(String), String(fd.get("bay_id") || "") || null), "Assigned");
}
export async function assignLinesAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(back(fd), async () => {
    const n = await ws.assignLines(ctx, String(fd.get("job_id")), fd.getAll("line_id").map(String), fd.getAll("technician_id").map(String), String(fd.get("bay_id") || "") || null);
    return withQ(back(fd), "ok", `Technicians assigned to ${n} work line${n === 1 ? "" : "s"}`);
  });
}
export async function markCompleteAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(back(fd), async () => {
    const n = await ws.markWorkComplete(ctx, String(fd.get("job_id")), fd.getAll("line_id").map(String).filter(Boolean));
    return withQ(back(fd), "ok", `Work marked complete for ${n} technician line${n === 1 ? "" : "s"}. Recorded under your name.`);
  });
}
export async function clockAction(fd: FormData) {
  const ctx = await requireCtx();
  const kind = String(fd.get("kind")) as "clock_in" | "pause" | "resume" | "clock_out";
  await run(back(fd, "/my-jobs"), async () => {
    await ws.clock(ctx, String(fd.get("line_id")), kind, { reason: String(fd.get("reason") ?? ""), confirmSwitch: fd.get("confirm") === "1", device: "web" });
  }, { clock_in: "Clocked in", resume: "Resumed", pause: "Paused", clock_out: "Work finished and clocked out" }[kind]);
}
export async function clockJobAction(fd: FormData) {
  const ctx = await requireCtx();
  const kind = String(fd.get("kind")) as "clock_in" | "pause" | "clock_out";
  await run(back(fd, "/my-jobs"), async () => {
    await ws.clockJob(ctx, String(fd.get("job_id")), kind, { reason: String(fd.get("reason") ?? ""), confirmSwitch: fd.get("confirm") === "1", device: "web" });
  }, { clock_in: "Clocked in on the job", pause: "Paused", clock_out: "Work finished and clocked out" }[kind]);
}
export async function correctClockAction(fd: FormData) {
  const ctx = await requireCtx();
  const at = String(fd.get("at"));
  await run(back(fd), () => ws.correctEvent(ctx, String(fd.get("event_id")), at.length === 16 ? `${at}:00+04:00` : at, String(fd.get("reason") ?? "")), "Clock event corrected");
}
export async function extraWorkAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(back(fd), async () => {
    await ws.reportExtraWork(ctx, String(fd.get("job_id")), obj(fd));
    return `${back(fd)}${back(fd).includes("?") ? "&" : "?"}ok=${encodeURIComponent("Extra work reported. The advisor is alerted and will quote it to the customer; carry on with the approved work")}`;
  });
}

export async function closeExtraWorkAction(fd: FormData) {
  const ctx = await requireCtx();
  const st = String(fd.get("status"));
  await run(back(fd), () => ws.closeExtraWork(ctx, String(fd.get("report_id")), st, fd.get("handled_note")), st === "quoted" ? "Marked as quoted" : "Marked as not needed");
}

export async function partRequestAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(back(fd), async () => {
    const s = await ws.requestPart(ctx, String(fd.get("job_id")), obj(fd));
    // UAT retest, 3 Dec: the message speaks to whoever pressed it; the technician does not add job lines.
    const tech = !canAnywhere(ctx, "jobs", "edit");
    const msg = s === "open" ? "Request sent · the store will issue it"
      : tech ? "Request sent · waiting for the service advisor to quote it to the customer"
      : "Part request saved. It is not in the approved work yet: add it under Job lines with + Add part and send it to the customer";
    return `${back(fd)}${back(fd).includes("?") ? "&" : "?"}ok=${encodeURIComponent(msg)}`;
  });
}
export async function qcAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("job_id"));
  await run(`/jobs/${id}`, async () => {
    const pass = await ws.recordQc(ctx, id, keyed(fd, "qc"), keyed(fd, "qcnote"), String(fd.get("note") ?? ""), String(fd.get("delay_reason") ?? ""));
    return `/jobs/${id}?ok=${pass ? "Quality check passed: the car is Ready" : "Quality check failed: sent back to the technician"}`;
  });
}
export async function deliverAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("job_id"));
  await run(`/jobs/${id}`, () => ws.deliver(ctx, id, obj(fd)), "Delivered to the customer");
}
export async function newBoardLinkAction() {
  const ctx = await requireCtx();
  await run("/workshop", () => ws.newBoardLink(ctx), "New wall-screen link made; the old one no longer works");
}

// ---------- price requests (PU-08) ----------
export async function createRfqAction(fd: FormData) {
  const { createRfq } = await import("@/lib/services/rfq");
  const ctx = await requireCtx();
  await run(back(fd, "/purchasing/rfq"), async () => {
    const r = await createRfq(ctx, { needed_by: String(fd.get("needed_by") ?? ""), note: String(fd.get("note") ?? ""), lines: lines(fd, ["item_id", "qty"]) });
    return `/purchasing/rfq/${r.id}?ok=${encodeURIComponent(`${r.docNo} created. Enter each supplier's quote below.`)}`;
  });
}
export async function rfqStepAction(fd: FormData) {
  const rq = await import("@/lib/services/rfq");
  const ctx = await requireCtx();
  const id = String(fd.get("id"));
  const step = String(fd.get("step"));
  await run(`/purchasing/rfq/${id}`, async () => {
    if (step === "quote") { await rq.saveQuote(ctx, id, { supplier_id: String(fd.get("supplier_id") ?? ""), lead_days: String(fd.get("lead_days") ?? ""), valid_until: String(fd.get("valid_until") ?? ""), note: String(fd.get("note") ?? ""), price: keyed(fd, "price") }); return; }
    if (step === "order") {
      const r = await rq.orderRfq(ctx, id, keyed(fd, "pick"));
      return `/purchasing/rfq/${id}?ok=${encodeURIComponent(`Draft purchase order${r.orders.length > 1 ? "s" : ""} ${r.orders.join(", ")} raised. Open ${r.orders.length > 1 ? "each" : "it"} and send for approval.`)}`;
    }
    if (step === "cancel") await rq.cancelRfq(ctx, id);
  }, step === "quote" ? "Quote saved" : "Cancelled");
}

// ---------- supplier warranty claims (OT-05) ----------
export async function openClaimAction(fd: FormData) {
  const sc = await import("@/lib/services/supplier-claims");
  const ctx = await requireCtx();
  await run(back(fd, "/purchasing/claims"), async () => {
    const r = await sc.openClaim(ctx, obj(fd));
    return `/purchasing/claims/${r.id}?ok=${encodeURIComponent(`${r.docNo} opened`)}`;
  });
}
export async function claimStepAction(fd: FormData) {
  const sc = await import("@/lib/services/supplier-claims");
  const ctx = await requireCtx();
  const id = String(fd.get("id"));
  const step = String(fd.get("step"));
  await run(`/purchasing/claims/${id}`, () => sc.workClaim(ctx, id, step, obj(fd)),
    ({ send: "Marked as sent to the supplier", credit: "Supplier credit recorded", replace: "Replacement received into stock", reject: "Recorded as rejected" } as Record<string, string>)[step] ?? "Saved");
}

// ---------- IN-03 tyres and batteries ----------
export async function serialAction(fd: FormData) {
  const ctx = await requireCtx();
  const { recordSerial } = await import("@/lib/services/tyres");
  await run(String(fd.get("$back") || `/jobs/${fd.get("job_id")}#lines`), async () => { await recordSerial(ctx, String(fd.get("line_id")), fd.get("serial_no")); }, "Serial number recorded: warranty can be checked by serial from search");
}

// ---------- SL-02 trade sales ----------
export async function createTradeOrderAction(fd: FormData) {
  const { createOrder } = await import("@/lib/services/trade-sales");
  const ctx = await requireCtx();
  await run(back(fd, "/billing/trade"), async () => {
    const r = await createOrder(ctx, obj(fd));
    return `/billing/trade/${r.id}?ok=${encodeURIComponent(`${r.docNo} created. Add the parts.`)}`;
  });
}
export async function tradeStepAction(fd: FormData) {
  const ts = await import("@/lib/services/trade-sales");
  const ctx = await requireCtx();
  const id = String(fd.get("id"));
  const step = String(fd.get("step"));
  const msg: Record<string, string> = { add: "Part added", update: "Line saved", save: "Changes saved", remove: "Line removed", confirm: "Confirmed: this is now a sales order", cancel: "Cancelled" };
  await run(`/billing/trade/${id}`, async () => {
    if (step === "add") await ts.addOrderLine(ctx, id, obj(fd));
    if (step === "remove") await ts.removeOrderLine(ctx, id, String(fd.get("line_id")));
    if (step === "update") await ts.updateOrderLine(ctx, id, String(fd.get("line_id")), obj(fd));
    // Line edits in the table are saved with Save changes, and with Confirm (no Save button on each line).
    if (step === "save" || step === "confirm") await ts.updateOrderLines(ctx, id, obj(fd));
    if (step === "confirm") await ts.confirmOrder(ctx, id, obj(fd));
    if (step === "cancel") await ts.cancelOrder(ctx, id);
    if (step === "deliver") {
      const r = await ts.deliver(ctx, id, { qty: keyed(fd, "dq"), received_by_name: String(fd.get("received_by_name") ?? ""), vehicle_ref: String(fd.get("vehicle_ref") ?? "") });
      return `/billing/trade/${id}?ok=${encodeURIComponent(`${r.docNo}: goods left the store. Print it for the customer to sign.`)}`;
    }
    if (step === "invoice") {
      const r = await ts.invoiceOrder(ctx, id);
      return `/invoices/${r.id}?ok=${encodeURIComponent(`${r.docNo} posted on credit terms`)}`;
    }
  }, msg[step]);
}
