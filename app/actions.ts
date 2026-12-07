"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { AppError, invalid } from "@/lib/errors";
import { safePath } from "@/lib/safe-path";
import { siteOrigin } from "@/lib/origin";
import { allow } from "@/lib/rate-limit";
import { COOKIE, requireCtx, requestMeta } from "@/lib/session";
import { login, logout, switchBranch, disableUser } from "@/lib/services/auth";
import { createCustomer, updateCustomer, createVehicle, addDriver, setDriverActive, mergeCustomers, setCustomerActive } from "@/lib/services/customers";
import { addJobLine, addEnquiryLine, removeLine, removeBundleGroup, changeStatus, assignTechnician, setNewTime, saveCheckin, addCheckinPhoto, withdrawLine } from "@/lib/services/jobs";
import { createEnquiry, updateEnquiry, markEnquiryLost, createJobCard } from "@/lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff, submitPublicDecisions, type StaffChannel } from "@/lib/services/quotations";
import { act } from "@/lib/services/workflow";
import { receiveStock, issueToJobLine, returnFromJobLine } from "@/lib/services/stock";
import { prepareMessage, confirmMessageSent } from "@/lib/services/messaging";
import { addBundle, saveBundle, addServices, setBundleActive } from "@/lib/services/bundles";
import * as admin from "@/lib/services/admin";
import { saveStyle, setMyMenuLayout } from "@/lib/services/style";
import * as tablets from "@/lib/services/tablets";
import { saveMaster, setMasterActive } from "@/lib/services/master-forms";

const obj = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([k]) => !k.startsWith("$")).map(([k, v]) => [k, String(v)]));
const withQ = (path: string, key: string, msg: string) => `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(msg)}`;

/** Runs a mutation; business errors come back to the same page as a message, never as a crash. */
async function run(back: string, fn: () => Promise<string | void>, okMsg?: string): Promise<never> {
  let target: string;
  try {
    const r = await fn();
    target = typeof r === "string" ? r : okMsg ? withQ(back, "ok", okMsg) : back;
    // Saved: the page goes back to the top (UAT, 2 Dec), unless it was asked to show a part of the page (#…).
    if (!target.includes("#")) target = withQ(target, "done", Date.now().toString(36));
  } catch (e) {
    if (e instanceof AppError) target = withQ(back, "err", e.message);
    else if (e instanceof Error && /must be|allows at most|cannot exceed/.test(e.message)) target = withQ(back, "err", e.message);
    else throw e;
  }
  revalidatePath("/", "layout");
  redirect(safePath(target));
}

// ---------- session ----------
export async function loginAction(fd: FormData) {
  let ok = false;
  let msg = "";
  try {
    const { token } = await login(String(fd.get("username")), String(fd.get("password")), await requestMeta());
    (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.COOKIE_SECURE === "true" || (await headers()).get("x-forwarded-proto") === "https" });
    ok = true;
  } catch (e) {
    if (e instanceof AppError) msg = e.message; else throw e;
  }
  redirect(ok ? "/" : `/login?err=${encodeURIComponent(msg)}`);
}

export async function logoutAction() {
  const jar = await cookies();
  await logout(jar.get(COOKIE)?.value);
  jar.delete(COOKIE);
  redirect(jar.get(tablets.TABLET_COOKIE)?.value ? "/tablet" : "/login");
}

export async function switchBranchAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(String(fd.get("$back") || "/"), () => switchBranch(ctx, String(fd.get("branch_id"))));
}

// ---------- customers, vehicles, enquiries ----------
export async function saveCustomerAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const back = String(fd.get("$back"));
  await run(back, async () => {
    const r = f.id ? await updateCustomer(ctx, f.id, f) : await createCustomer(ctx, f);
    if (r.duplicates) return withQ(withQ(back, "dups", JSON.stringify(r.duplicates)), "form", JSON.stringify(f));
    return `/customers/${r.id}?ok=Saved`;
  });
}

export async function addVehicleAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const back = String(fd.get("$back"));
  await run(back, async () => {
    const r = await createVehicle(ctx, f);
    if (r.duplicates) return withQ(withQ(back, "vdups", JSON.stringify(r.duplicates)), "vform", JSON.stringify(f));
    return withQ(back, "ok", "Vehicle added");
  });
}

export async function driverAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  await run(back, async () => {
    if (fd.get("driver_id")) { await setDriverActive(ctx, String(fd.get("driver_id")), fd.get("active") === "1"); return withQ(back, "ok", fd.get("active") === "1" ? "Driver put back on the list" : "Driver taken off the list"); }
    await addDriver(ctx, String(fd.get("customer_id")), obj(fd));
    return withQ(back, "ok", "Driver added");
  });
}

/**
 * Client, 7 Dec: merge this (duplicate) customer into another one, found by its customer no. or mobile.
 * The page of the customer kept opens afterwards.
 */
/** Client, 7 Dec: Active / Inactive on the customer profile. */
export async function customerActiveAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("customer_id") ?? "");
  const active = fd.get("active") === "true";
  await run(`/customers/${id}`, () => setCustomerActive(ctx, id, active), active ? "Customer is active again" : "Customer made inactive");
}

export async function mergeCustomerAction(fd: FormData) {
  const ctx = await requireCtx();
  const fromId = String(fd.get("customer_id") ?? "");
  const back = `/customers/${fromId}`;
  await run(back, async () => {
    const key = String(fd.get("into") ?? "").trim();
    if (!key) throw new AppError("validation", "Enter the customer no. or mobile of the customer to keep.");
    const { findCustomerForMerge } = await import("@/lib/services/customers");
    const into = await findCustomerForMerge(ctx, key, fromId);
    const r = await mergeCustomers(ctx, fromId, into.id, fd.get("reason"));
    const moved = Object.values(r.moved).reduce((a, b) => a + b, 0);
    return withQ(`/customers/${r.into}`, "ok", `Merged: ${moved} record(s) moved from the duplicate${r.journals.length ? `, balance moved by ${r.journals.join(", ")}` : ""}.`);
  });
}

export async function createEnquiryAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(String(fd.get("$back") || "/enquiries/new"), async () => {
    if (fd.get("$quote") === "1" && !fd.get("vehicle_id")) throw invalid("Choose the car to quote for.");
    const r = await createEnquiry(ctx, obj(fd));
    // New quotation (UAT, 2 Dec): the enquiry is made in the background and the quotation opens, already filled
    // with the standard work for the complaints.
    if (fd.get("$quote") === "1") {
      const { createQuotation } = await import("@/lib/services/quote-flow");
      const q = await createQuotation(ctx, r.id);
      return `/quotations/${q.id}?ok=${encodeURIComponent(`Quotation ${q.docNo} created from the complaints. Check the work and prices, then save it`)}`;
    }
    return `/enquiries/${r.id}?ok=${encodeURIComponent(`Enquiry ${r.docNo} saved`)}`;
  });
}

export async function updateEnquiryAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = String(fd.get("id"));
  await run(`/enquiries/${id}`, () => updateEnquiry(ctx, id, obj(fd)), "Enquiry saved");
}

/** The reason from the pick list, with the optional note after it. */
function withNote(fd: FormData) {
  const r = String(fd.get("reason") || "").trim(), n = String(fd.get("note") || "").trim();
  return r && n ? `${r}: ${n}` : r || n;
}

export async function lostEnquiryAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(String(fd.get("$back") || "/enquiries"), () => markEnquiryLost(ctx, String(fd.get("id")), withNote(fd)), String(fd.get("$done") || "Enquiry cancelled"));
}

// ---------- work lines and quotations (enquiry first, job card for extra work) ----------
export async function addLineAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const back = String(fd.get("$back"));
  await run(back, async () => {
    const r = f.owner_kind === "job" ? await addJobLine(ctx, f.owner_id, f) : await addEnquiryLine(ctx, f.owner_id, f);
    return withQ(back, "ok", r.belowMargin ? "Line added. Needs manager approval: price below allowed level" : "Line added");
  });
}

export async function addBundleAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const back = String(fd.get("$back"));
  await run(back, async () => {
    const r = await addBundle(ctx, { kind: f.owner_kind === "job" ? "job" : "enquiry", id: f.owner_id }, f.bundle_id, f);
    return withQ(back, "ok", `${r.name} added: ${r.count} lines${r.belowMargin ? ". Needs manager approval: price below allowed level" : ""}`);
  });
}

export async function addSuggestedAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  await run(back, async () => {
    const n = await addServices(ctx, { kind: "enquiry", id: String(fd.get("enquiry_id")) }, fd.getAll("service_id").map(String));
    return withQ(back, "ok", `${n} suggested service${n === 1 ? "" : "s"} added`);
  });
}

export async function saveBundleAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const lines = fd.getAll("l_kind").map((k, i) => ({ kind: String(k), ref: String(fd.getAll("l_ref")[i] ?? ""), qty: String(fd.getAll("l_qty")[i] ?? ""), price: String(fd.getAll("l_price")[i] ?? "") }));
  await run("/admin/bundles" + (f.id ? `?id=${f.id}` : "?new=1"), async () => { await saveBundle(ctx, f, lines); return withQ("/admin/bundles", "ok", "Bundle saved"); });
}

export async function bundleActiveAction(fd: FormData) {
  const ctx = await requireCtx();
  const on = fd.get("active") === "1";
  await run("/admin/bundles", async () => { const n = await setBundleActive(ctx, String(fd.get("id")), on); return withQ("/admin/bundles", "ok", `${n} switched ${on ? "on" : "off"}`); });
}

export async function removeLineAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  await run(back, async () => {
    // Changes typed in the other lines are saved first, so removing a line does not lose them (UAT, 3 Dec).
    if ([...fd.keys()].some((k) => k.startsWith("ln."))) {
      const { updateLinesFromForm } = await import("@/lib/services/quote-flow");
      const lineId = String(fd.get("line_id"));
      await updateLinesFromForm(ctx, Object.fromEntries([...fd.entries()].filter(([k]) => k.startsWith("ln.") && !k.startsWith(`ln.${lineId}.`)).map(([k, v]) => [k, String(v)])));
    }
    const r = await removeLine(ctx, String(fd.get("line_id")));
    return withQ(back, "ok", `Line removed${quoteNote(r.cancelled)}`);
  });
}

/** Tells the advisor when a removal cancelled an open quotation, so a new revision is saved and sent. */
const quoteNote = (cancelled: string[]) => cancelled.length
  ? `. Quotation ${cancelled.join(", ")} was cancelled because it listed this work: save a new revision and send it to the customer again`
  : "";

export async function removeBundleAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  await run(back, async () => {
    const r = await removeBundleGroup(ctx, String(fd.get("bundle_group")));
    return withQ(back, "ok", `Bundle removed: ${r.count} lines${quoteNote(r.cancelled)}`);
  });
}

export async function saveQuotationAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  await run(back, async () => {
    // The lines are edited in the table and saved with the quotation (no Save button on each line).
    const { updateLinesFromForm } = await import("@/lib/services/quote-flow");
    await updateLinesFromForm(ctx, obj(fd));
    const r = await saveQuotation(ctx, String(fd.get("enquiry_id")), obj(fd));
    // A new revision opens its own page, not the earlier one the Save was pressed on.
    const to = back.startsWith("/quotations/") ? `/quotations/${r.id}` : back;
    return withQ(to, "ok", r.status === "pending_internal_approval" ? `Quotation ${r.docNo} saved and sent for manager approval: ${r.reasons.join("; ")}` : `Quotation ${r.docNo} saved and ready to send`);
  });
}

/** Creates the customer approval link and prepares the WhatsApp text. Staff send it themselves. */
export async function sendQuotationAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  const base = await siteOrigin();
  await run(back, async () => {
    const { token, enquiryId, jobId, pendingTotal, pendingItems } = await sendQuotation(ctx, String(fd.get("quotation_id")));
    // Extra work on a running job: the message names only the extra work and its cost (UAT, 2 Dec).
    const msg = jobId
      ? await prepareMessage(ctx, { jobId }, "extra_work_for_approval", { link: `${base}/q/${token}`, doc_no: String(fd.get("doc_no")), amount: pendingTotal, items: pendingItems })
      : await prepareMessage(ctx, { enquiryId }, "quotation_for_approval", { link: `${base}/q/${token}`, doc_no: String(fd.get("doc_no")), amount: String(fd.get("amount") || "") });
    return withQ(back, "msg", msg.id);
  });
}

export async function staffDecisionAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  const decisions = Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith("d_")).map(([k, v]) => [k.slice(2), v as "approved" | "declined"]));
  await run(String(fd.get("$back")), async () => {
    const r = await recordDecisionsByStaff(ctx, f.quotation_id, decisions, f.channel as StaffChannel, f.note || null);
    // The approval made the job card (UAT, 2 Dec): open it.
    if (r.jobCreated) return `/jobs/${r.jobCreated.id}?ok=${encodeURIComponent(`Customer's answer recorded. Job card ${r.jobCreated.docNo} created as a draft with the approved work${r.jobCreated.backOrdered ? ". A part is not in stock: find it from its line" : ""}. Complete it when the car arrives`)}`;
  }, "Customer decision recorded");
}

export async function publicDecisionAction(fd: FormData) {
  const token = String(fd.get("token"));
  const decisions = Object.fromEntries(
    [...fd.entries()].filter(([k]) => k.startsWith("line_")).map(([k]) => [k.slice(5), "approved" as const]),
  );
  for (const k of String(fd.get("all_lines")).split(",")) if (!decisions[k]) (decisions as Record<string, string>)[k] = "declined";
  let target = `/q/${encodeURIComponent(token)}?done=1`;
  if (!await allow("quote", (await requestMeta()).ip, 20, 60 * 60_000)) redirect(`/q/${encodeURIComponent(token)}?err=${encodeURIComponent("Too many tries. Please try again later.")}`);
  try { await submitPublicDecisions(token, decisions as Record<string, "approved" | "declined">); }
  catch (e) { if (e instanceof AppError) target = `/q/${encodeURIComponent(token)}?err=${encodeURIComponent(e.message)}`; else throw e; }
  redirect(target);
}

// ---------- job cards (only from an approved quotation) ----------
export async function createJobAction(fd: FormData) {
  const ctx = await requireCtx();
  const enquiryId = String(fd.get("enquiry_id"));
  await run(`/enquiries/${enquiryId}`, async () => {
    const r = await createJobCard(ctx, enquiryId, obj(fd));
    if (r.existing) return `/jobs/${r.id}?ok=${encodeURIComponent(`Job card ${r.docNo} was already created from this quotation`)}`;
    return `/jobs/${r.id}?ok=${encodeURIComponent(`Job card ${r.docNo} created from the approved quotation${r.backOrdered ? ". A part is back-ordered" : ""}`)}`;
  });
}

export async function statusAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  if (f.to === "cancelled") f.reason = withNote(fd);
  await run(`/jobs/${f.job_id}`, () => changeStatus(ctx, f.job_id, f.to, f), f.to === "cancelled" ? "Job card cancelled" : "Status updated");
}

// ---------- manual messages ----------
export async function whatsappAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  const jobId = optional(fd, "job_id");
  const enquiryId = optional(fd, "enquiry_id");
  await run(back, async () => {
    const msg = await prepareMessage(ctx, jobId ? { jobId } : { enquiryId: enquiryId! }, String(fd.get("event")));
    return withQ(back, "msg", msg.id);
  });
}

/** Late job: set the new promised time with a reason, then prepare the WhatsApp message to the customer. */
export async function newTimeAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back"));
  const jobId = String(fd.get("job_id"));
  const f = obj(fd);
  await run(back, async () => {
    const r = await setNewTime(ctx, jobId, f);
    const msg = await prepareMessage(ctx, { jobId }, "new_time", { promised: r.label, reason: r.reason.toLowerCase() });
    return withQ(back, "msg", msg.id);
  });
}

export async function checkinAction(fd: FormData) {
  const ctx = await requireCtx();
  const jobId = String(fd.get("job_id"));
  const draft = fd.get("$draft") === "1";
  // One press on a draft job card (UAT, 2 Dec): odometer, fuel, vehicle details, damage, signature and the photos
  // taken now are saved together, and the job card becomes active.
  const photos: { label: string; file: { name: string; type: string; bytes: Buffer } }[] = [];
  for (const [k, v] of fd.entries()) {
    if (!k.startsWith("photo_") || !(v instanceof File) || !v.size) continue;
    photos.push({ label: k.slice(6).replace(/_/g, " "), file: { name: v.name, type: v.type, bytes: Buffer.from(await v.arrayBuffer()) } });
  }
  await run(`/jobs/${jobId}`, async () => {
    await saveCheckin(ctx, jobId, obj(fd));
    for (const p of photos) await addCheckinPhoto(ctx, jobId, p.label, p.file);
  }, draft ? `Job card saved${photos.length ? ` with ${photos.length} photo${photos.length === 1 ? "" : "s"}` : ""}. The car is checked in and work can start` : "Check-in saved");
}

export async function checkinPhotoAction(fd: FormData) {
  const ctx = await requireCtx();
  const jobId = String(fd.get("job_id"));
  // Several photos can be chosen at once; each is saved with the same label.
  const files = await Promise.all(fd.getAll("photo").filter((f): f is File => f instanceof File && f.size > 0)
    .map(async (f) => ({ name: f.name, type: f.type, bytes: Buffer.from(await f.arrayBuffer()) })));
  await run(`/jobs/${jobId}`, async () => {
    if (!files.length) await addCheckinPhoto(ctx, jobId, String(fd.get("label") || ""), undefined);
    for (const file of files) await addCheckinPhoto(ctx, jobId, String(fd.get("label") || ""), file);
  }, files.length > 1 ? `${files.length} photos added` : "Photo added");
}

export async function confirmMessageAction(fd: FormData) {
  const ctx = await requireCtx();
  const u = new URL(String(fd.get("$back")), "http://local");
  u.searchParams.delete("msg"); u.searchParams.delete("ok"); u.searchParams.delete("err");
  const back = u.pathname + u.search;
  await run(back, () => confirmMessageSent(ctx, String(fd.get("id"))), "Message marked as sent");
}

const optional = (fd: FormData, k: string) => (fd.get(k) ? String(fd.get(k)) : null);

// ---------- approvals ----------
export async function approvalAction(fd: FormData) {
  const ctx = await requireCtx();
  const action = String(fd.get("action")) as "approved" | "rejected" | "sent_back";
  await run("/approvals", async () => { await act(ctx, String(fd.get("task_id")), action, String(fd.get("comment") || "")); }, action === "approved" ? "Approved" : action === "rejected" ? "Rejected" : "Sent back");
}

/**
 * Client, 5 Dec: approve several items of the inbox in one press. Each item is approved on its own, with the same
 * checks as its own Approve button (own documents, eligibility, already dealt with); one that cannot be approved is
 * left in the inbox and named in the message, the rest go through.
 */
export async function approveSelectedAction(fd: FormData) {
  const ctx = await requireCtx();
  const ids = [...new Set(fd.getAll("task_id").map(String).filter(Boolean))];
  const comment = String(fd.get("comment") || "");
  await run("/approvals", async () => {
    if (!ids.length) throw invalid("Tick the items to approve first.");
    let ok = 0;
    const failed: string[] = [];
    for (const id of ids) {
      try { await act(ctx, id, "approved", comment); ok++; }
      catch (e) { if (e instanceof AppError) failed.push(e.message); else throw e; }
    }
    if (!failed.length) return withQ("/approvals", "ok", `${ok} item${ok === 1 ? "" : "s"} approved`);
    const why = [...new Set(failed)].join(" ");
    return withQ("/approvals", ok ? "ok" : "err", `${ok} approved, ${failed.length} not approved: ${why}`);
  });
}

// ---------- stock ----------
export async function receiveStockAction(fd: FormData) {
  const ctx = await requireCtx();
  const f = obj(fd);
  await run("/stock", async () => { await receiveStock(ctx, { item_id: f.item_id, qty: f.qty, unit_cost: f.unit_cost, kind: f.kind as "receipt", ref: f.ref }); }, "Stock received");
}

export async function issueAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(String(fd.get("$back") || `/jobs/${fd.get("job_id")}`), async () => {
    const r = await issueToJobLine(ctx, String(fd.get("line_id")), String(fd.get("qty")), String(fd.get("request_key") ?? ""));
    if (r.duplicate) return withQ(String(fd.get("$back") || `/jobs/${fd.get("job_id")}`), "ok", "Already issued: this was a repeat of the same request, nothing was issued twice");
  }, "Parts issued to the job");
}

/** Issue every approved part listed on the job card's next step (UAT, 3 Dec). Each line has its own retry key. */
export async function issueAllAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back") || `/jobs/${fd.get("job_id")}`);
  const key = String(fd.get("request_key") ?? "");
  const lines = [...fd.keys()].filter((k) => k.startsWith("qty.")).map((k) => [k.slice(4), String(fd.get(k))] as const);
  await run(back, async () => {
    let done = 0;
    for (const [lineId, qty] of lines) if (!(await issueToJobLine(ctx, lineId, qty, key ? `${key}:${lineId}` : undefined)).duplicate) done++;
    if (!done) return withQ(back, "ok", "Already issued: this was a repeat of the same request, nothing was issued twice");
    return withQ(back, "ok", `${done} part line${done === 1 ? "" : "s"} issued to the job`);
  });
}

export async function returnToStoreAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = String(fd.get("$back") || `/jobs/${fd.get("job_id")}`);
  await run(back, async () => {
    const r = await returnFromJobLine(ctx, String(fd.get("line_id")), String(fd.get("qty")), String(fd.get("request_key") ?? "") || undefined);
    if (r.duplicate) return withQ(back, "ok", "Already returned: this was a repeat of the same request");
  }, "Parts returned to the store");
}

export async function withdrawLineAction(fd: FormData) {
  const ctx = await requireCtx();
  await run(String(fd.get("$back")), async () => { await withdrawLine(ctx, String(fd.get("line_id")), String(fd.get("reason") ?? "")); }, "Line withdrawn and saved as deferred work");
}

// ---------- admin ----------
export async function saveBranchAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/branches", async () => { await admin.saveBranch(ctx, obj(fd)); }, "Branch saved");
}
export async function branchActiveAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/branches", () => admin.setBranchActive(ctx, String(fd.get("id")), fd.get("active") === "true"), "Branch updated");
}
export async function createUserAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/users", async () => { await admin.createUser(ctx, { ...obj(fd), branch_ids: fd.getAll("branch_ids").map(String) }); }, "User created");
}
export async function userRoleAction(fd: FormData) {
  const ctx = await requireCtx();
  const b = String(fd.get("branch_id"));
  await run("/admin/users", () => admin.setUserBranchRole(ctx, String(fd.get("user_id")), b === "ALL" ? null : b, String(fd.get("role_id")) || null), "Access updated");
}
export async function userAccessAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/users", () => admin.setUserAccess(ctx, String(fd.get("user_id")), fd.get("role_id"), fd.getAll("branch_ids").map(String)), "Access updated");
}
export async function userPinAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/users", () => admin.setUserPin(ctx, String(fd.get("user_id")), String(fd.get("pin") ?? "")), "PIN set");
}
export async function disableUserAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/users", () => disableUser(ctx, String(fd.get("user_id"))), "User disabled; sessions ended and access removed at every branch");
}
export async function resetPasswordAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/users", () => admin.resetPassword(ctx, String(fd.get("user_id")), String(fd.get("password"))), "Password reset");
}
export async function createRoleAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/roles", async () => { const r = await admin.createRole(ctx, obj(fd)); return `/admin/roles?role=${r.id}&ok=Role%20created`; });
}
export async function saveMatrixAction(fd: FormData) {
  const ctx = await requireCtx();
  const roleId = String(fd.get("role_id"));
  const granted = [...fd.keys()].filter((k) => k.startsWith("p:")).map((k) => k.slice(2));
  const fields = Object.fromEntries([...fd.entries()].filter(([k]) => k.startsWith("f:")).map(([k, v]) => [k.slice(2), String(v)]));
  await run(`/admin/roles?role=${roleId}`, () => admin.saveRoleMatrix(ctx, roleId, granted, fields), "Permissions saved");
}
export async function seriesAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/numbering", () => admin.updateSeries(ctx, String(fd.get("branch_id")), String(fd.get("doc_type")), obj(fd)), "Series updated");
}
export async function settingAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/settings", () => admin.updateSetting(ctx, String(fd.get("id")), String(fd.get("value"))), "Setting saved");
}
export async function workflowToggleAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/workflows", () => admin.toggleWorkflow(ctx, String(fd.get("id")), fd.get("enabled") === "true"), "Workflow updated");
}
export async function stepAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/admin/workflows", () => admin.saveStepLimits(ctx, String(fd.get("id")), obj(fd)), "Step saved");
}

// ---------- master forms ----------
export async function saveMasterAction(fd: FormData) {
  const ctx = await requireCtx();
  const key = String(fd.get("$master"));
  const editKey = fd.get("$key") ? String(fd.get("$key")) : null;
  const base = masterBase(key, fd);
  const back = editKey ? `${base}?edit=${encodeURIComponent(editKey)}` : base;
  await run(back, async () => { await saveMaster(ctx, key, obj(fd), editKey); return `${base}?ok=Saved`; });
}
export async function masterActiveAction(fd: FormData) {
  const ctx = await requireCtx();
  const key = String(fd.get("$master"));
  await run(masterBase(key, fd), () => setMasterActive(ctx, key, String(fd.get("$key")), fd.get("active") === "true"), "Updated");
}
/** Client, 4 Dec: the Chart of accounts also has its own screen under Accounting, and its forms return there. */
function masterBase(key: string, fd: FormData) {
  // Client, 7 Dec: an item edited from its profile (the Edit item popup) goes back to the profile.
  const itemBack = /^\/stock\/items\/[0-9a-f-]{36}$/.exec(String(fd.get("$back") ?? ""));
  if (key === "items" && itemBack) return itemBack[0];
  // Client, 7 Dec: the same for a supplier edited on the supplier profile.
  const suppBack = /^\/purchasing\/suppliers\/[0-9a-f-]{36}$/.exec(String(fd.get("$back") ?? ""));
  if (key === "suppliers" && suppBack) return suppBack[0];
  return key === "accounts" && String(fd.get("$back") ?? "").startsWith("/accounts/chart") ? "/accounts/chart" : `/admin/masters/${key}`;
}

// ---------- quick PIN on bay tablets ----------
const secureCookie = async () => process.env.COOKIE_SECURE === "true" || (await headers()).get("x-forwarded-proto") === "https";

/** A manager, signed in on the tablet itself, makes this browser a bay tablet; they are signed out. */
export async function tabletSetupAction(fd: FormData) {
  const ctx = await requireCtx();
  let token = "";
  let err = "";
  try { token = (await tablets.addTablet(ctx, String(fd.get("name") ?? ""))).token; }
  catch (e) { if (e instanceof AppError) err = e.message; else throw e; }
  if (err) redirect(withQ("/workshop/tablets", "err", err));
  const jar = await cookies();
  jar.set(tablets.TABLET_COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365 * 3, secure: await secureCookie() });
  await logout(jar.get(COOKIE)?.value);
  jar.delete(COOKIE);
  redirect("/tablet");
}

export async function removeTabletAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/workshop/tablets", () => tablets.removeTablet(ctx, String(fd.get("tablet_id"))), "Tablet removed. Its PIN sign-in no longer works.");
}

export async function clearPinAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/workshop/tablets", () => tablets.clearPin(ctx, String(fd.get("user_id"))), "PIN cleared. The technician sets a new one after signing in with the password.");
}

export async function setPinAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/me/pin", () => tablets.setPin(ctx, String(fd.get("pin") ?? ""), String(fd.get("pin2") ?? "")), "PIN saved. Use it on the bay tablet.");
}

export async function pinLoginAction(fd: FormData) {
  const jar = await cookies();
  const userId = String(fd.get("user_id") ?? "");
  let err = "";
  try {
    const { token } = await tablets.pinLogin(jar.get(tablets.TABLET_COOKIE)?.value, userId, String(fd.get("pin") ?? ""), await requestMeta());
    jar.set(COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", secure: await secureCookie() });
  } catch (e) { if (e instanceof AppError) err = e.message; else throw e; }
  redirect(err ? `/tablet?u=${encodeURIComponent(userId)}&err=${encodeURIComponent(err.replace("user name or password", "PIN"))}` : "/my-jobs");
}

/** Lock: ends the PIN session and goes back to the names on the tablet. */
export async function tabletLockAction() {
  const jar = await cookies();
  await logout(jar.get(COOKIE)?.value);
  jar.delete(COOKIE);
  redirect("/tablet");
}

// ---------- look and night mode ----------
export async function saveStyleAction(fd: FormData) {
  const ctx = await requireCtx();
  const logo = fd.get("logo");
  const fields = Object.fromEntries([...fd.entries()].filter(([k, v]) => !k.startsWith("$") && typeof v === "string"));
  await run("/admin/style", () => saveStyle(ctx, fields, logo instanceof File ? logo : null), "Style saved. Everyone sees it on their next page.");
}

/** The person's own menu position (top, left, or "" for the company default), from their name menu. */
export async function setMyMenuAction(value: string): Promise<{ ok: boolean; error?: string }> {
  const ctx = await requireCtx();
  try {
    await setMyMenuLayout(ctx, value);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}
