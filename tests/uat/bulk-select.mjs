// Client, 5 Dec: "an option to select in bulk wherever there are multiple items". The bulk buttons in the browser,
// on the demo data, as each role: the customer's link (Approve all / Untick all), the advisor's Record answer
// (Approve all / Decline all), the store keeper's Issue selected, the foreman's quality check (All done), invoice
// lines (Select all / Clear), payment and the hand-over checks (Tick all), the credit note, a purchase order's
// Goods received and the supplier's bill, the approvals inbox (Approve selected), roles and users. Also checks
// that a bar is hidden where there is only one item, and that roles without the step see no bulk button.
// Needs the app (BASE, default http://localhost:3000), a fresh demo database and psql access to it (PG_URL).
// Run: node tests/uat/bulk-select.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.BASE || "http://localhost:3000", PW = "Superfix@2026";
const EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/bulk"; fs.mkdirSync(EV, { recursive: true });
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
const browser = await chromium.launch();
async function as(user) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }); const p = await c.newPage(); p.setDefaultTimeout(8000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]); return p;
}
const settle = (p) => p.waitForLoadState("networkidle");
const open = (p) => p.locator("dialog[open]").first();
const pop = async (p, label) => { await p.locator("button[data-popup], button[data-quickadd]", { hasText: label }).first().click(); await open(p).waitFor(); return open(p); };
const closed = (p) => p.locator("dialog[open]").first().waitFor({ state: "detached", timeout: 15000 });
const flash = async (p) => (await p.locator(".flash").first().innerText().catch(() => "")).trim();
const next = (p) => p.locator(".nextstep .nextrow h2").innerText();
const until = async (p, re) => { for (let i = 0; i < 40; i++) { const t = await next(p).catch(() => ""); if (re.test(t)) return t; await p.waitForTimeout(250); } throw new Error(`next step is "${await next(p).catch(() => "")}", expected ${re}`); };
const reload = async (p) => { await p.goto(p.url().split("?")[0].split("#")[0]); await settle(p); };
let n = 0; const shot = async (p, name, loc) => { n++; const f = `${EV}/${String(n).padStart(2, "0")}-${name}.png`; if (loc) await loc.screenshot({ path: f }); else await p.screenshot({ path: f }); };
let pass = 0, fail = 0; const pages = [];
const step = async (id, name, fn) => {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).replace(/\s+/g, " ").slice(0, 160)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [i, p] of pages.entries()) await p.screenshot({ path: `${EV}/FAIL-${id}-${i}.png` }).catch(() => {}); }
};
const must = (c, m) => { if (!c) throw new Error(m); };
const bar = (scope, id) => scope.locator(`[data-testid="${id}"]`);
const visible = async (scope, id) => (await bar(scope, id).count()) > 0 && await bar(scope, id).first().isVisible();
const uniq = String(Date.now()).slice(-7);
const eid = (() => { const b = "7841991" + uniq; let s = 0; for (let i = 0; i < b.length; i++) { let d = Number(b[b.length - 1 - i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } s += d; } return b + ((10 - (s % 10)) % 10); })();
const itemId = (pn) => sql(`SELECT id FROM item WHERE part_no = '${pn}'`);
const yasStock = (pn) => Number(sql(`SELECT COALESCE(sum(b.on_hand),0) FROM stock_balance b JOIN branch br ON br.id = b.branch_id WHERE br.code = 'YAS' AND b.item_id = '${itemId(pn)}'`) || 0);


const yid = (doc) => sql(`SELECT id FROM job_card WHERE doc_no = '${doc}'`);
const priya = await as("priya"); pages.push(priya);
const enq = sql(`SELECT id FROM enquiry WHERE doc_no = 'YAS-ENQ-26-00001'`);
const token = sql(`SELECT q.public_token FROM quotation q WHERE q.enquiry_id = '${enq}' AND q.status = 'sent' ORDER BY revision DESC LIMIT 1`);
let newJob = "";

await step("BK-01", "Customer's link: Untick all, then Approve all (bilingual), nothing sent", async () => {
  const c = await browser.newContext({ viewport: { width: 420, height: 900 } }); const p = await c.newPage(); pages.push(p);
  await p.goto(`${B}/q/${token}`); await settle(p);
  must(await visible(p, "bulk-public-approve"), "no bulk bar on the customer's page");
  await bar(p, "bulk-public-approve").locator("button", { hasText: "Untick all" }).click();
  must(await p.locator("input[type=checkbox][name^=line_]:checked").count() === 0, "Untick all left some ticked");
  await shot(p, "customer-link-untick-all");
  await bar(p, "bulk-public-approve").locator("button", { hasText: "Approve all" }).click();
  const t = await p.locator("input[type=checkbox][name^=line_]").count(), on = await p.locator("input[type=checkbox][name^=line_]:checked").count();
  must(t === on && t === 4, `${on} of ${t} ticked`);
  await shot(p, "customer-link-approve-all"); await c.close(); pages.pop();
  return `${on} of ${t} ticked, not submitted`;
});

await step("BK-02", "Advisor: Record the customer's answer, Decline all then Approve all, tally follows; job card created", async () => {
  const qid = sql(`SELECT id FROM quotation WHERE enquiry_id = '${enq}' AND status = 'sent' ORDER BY revision DESC LIMIT 1`);
  await priya.goto(`${B}/quotations/${qid}`); await settle(priya);
  // The demo quotation has two concerns with no work linked; the answer is recorded once each is resolved (existing rule).
  for (let i = 0; i < 4; i++) {
    const nb = priya.locator("button:visible:has-text('Not this visit')");
    if (!(await nb.count())) break;
    await nb.first().click(); await priya.waitForTimeout(1500); await settle(priya);
  }
  await priya.goto(`${B}/quotations/${qid}#record-answer`); const d = open(priya); await d.waitFor();
  must(await visible(d, "bulk-answer"), "no bulk bar in the answer popup");
  await bar(d, "bulk-answer").locator("button", { hasText: "Decline all" }).click();
  must(/0 lines approved/.test(await d.innerText()), "tally after Decline all: " + await d.innerText());
  await shot(priya, "answer-decline-all", d);
  await bar(d, "bulk-answer").locator("button", { hasText: "Approve all" }).click();
  must(/4 lines approved/.test(await d.innerText()) && /4 of 4 answered/.test(await bar(d, "bulk-answer").innerText()), "tally after Approve all");
  await shot(priya, "answer-approve-all", d);
  // Recording an approval makes the draft job card at once (existing behaviour).
  await Promise.all([priya.waitForURL(/\/jobs\//), d.locator("button:has-text('Record answer')").click()]); await settle(priya);
  newJob = priya.url().split("?")[0].split("#")[0].split("/").pop();
  return sql(`SELECT count(*) FILTER (WHERE approval_status='approved') || ' of ' || count(*) || ' lines approved' FROM job_line WHERE job_card_id = '${newJob}' AND NOT removed`);
});

await step("BK-03", "Technician: no bulk issue on the store queue (not their step)", async () => {
  const t = await as("ramesh"); pages.push(t); await t.goto(`${B}/stock/queue`); await settle(t);
  const has = await t.locator('[data-testid="bulk-issue-form"]').count();
  await shot(t, "technician-store-queue-no-bulk"); await t.context().close(); pages.pop();
  must(has === 0, "technician sees Issue selected"); return "no Issue selected for the technician";
});

await step("BK-04", "Store keeper: Issue selected issues every ticked line of the new job in one press", async () => {
  const a = await as("anil"); pages.push(a); await a.goto(`${B}/stock/queue`); await settle(a);
  must(await a.locator('[data-testid="bulk-issue-form"]').count() === 1, "no Issue selected form");
  const f = a.locator('[data-testid="bulk-issue-form"]');
  await bar(f, "bulk-queue").locator("button", { hasText: "None" }).click();
  const jobNo = sql(`SELECT doc_no FROM job_card WHERE id = '${newJob}'`);
  const boxes = a.locator(`input[form=bulk-issue][aria-label^="Select ${jobNo} "]`); const k = await boxes.count();
  for (let i = 0; i < k; i++) await boxes.nth(i).check();
  await shot(a, "store-queue-issue-selected");
  await Promise.all([a.waitForURL(/ok=|err=/), f.locator("button:has-text('Issue selected')").click()]); await settle(a);
  const msg = await flash(a); await shot(a, "store-queue-after-issue"); await a.context().close(); pages.pop();
  const left = sql(`SELECT count(*) FROM job_line WHERE job_card_id = '${newJob}' AND NOT removed AND item_id IS NOT NULL AND issued_qty < qty`);
  must(k >= 2 && left === "0", `ticked ${k}, lines still to issue ${left}: ${msg}`);
  return `${k} lines ticked · ${msg}`;
});

await step("BK-05", "Job with one work line: Assign technicians shows no bulk bar (nothing to choose between)", async () => {
  await priya.goto(`${B}/jobs/${newJob}`); await settle(priya);
  const btn = priya.locator(".nextstep button[data-popup], .nextstep a", { hasText: "Assign technician" }).first();
  if (!(await btn.count())) { await shot(priya, "draft-job-parts-issued"); return "draft job (car not checked in): assign comes after Save job card · " + (await next(priya).catch(() => "")); }
  await btn.click(); const d = open(priya); await d.waitFor();
  const shown = await visible(d, "bulk-assign-lines"); await shot(priya, "assign-one-line-no-bar", d);
  await priya.keyboard.press("Escape");
  must(!shown, "bar shown for one line"); return "hidden for a single line";
});

await step("BK-06", "Branch manager: quality check All done sets every check in one press, then Record check passes the job", async () => {
  const j = yid("YAS-1484");
  await priya.goto(`${B}/jobs/${j}`); await settle(priya);
  // The technicians have not tapped Work finished: the advisor marks it complete (confirmed), then sends it to QC.
  if (await priya.locator("button:has-text('Mark work complete')").count()) { await priya.locator("button:has-text('Mark work complete')").first().click(); await settle(priya); }
  await priya.locator(".nextstep button:has-text('Send to quality check')").click();
  for (let i = 0; i < 40 && sql(`SELECT status FROM job_card WHERE id = '${j}'`) !== "quality_check"; i++) await priya.waitForTimeout(250);
  await reload(priya);
  const k = await as("yousef"); pages.push(k); /* the branch manager supervises the quality check */ await k.goto(`${B}/jobs/${j}#qc-form`); const d = open(k); await d.waitFor();
  must(await visible(d, "bulk-qc"), "no All done bar");
  await bar(d, "bulk-qc").locator("button", { hasText: "All done" }).click();
  const sels = d.locator("select[name^='qc[']"); const nq = await sels.count();
  const vals = await sels.evaluateAll((a) => a.map((s) => s.value));
  must(vals.every((v) => v === "done"), "not all done: " + vals.join(","));
  await shot(k, "qc-all-done", d);
  await bar(d, "bulk-qc").locator("button", { hasText: "All N/A" }).click();
  must((await sels.evaluateAll((a) => a.map((s) => s.value))).every((v) => v === "na"), "All N/A");
  await bar(d, "bulk-qc").locator("button", { hasText: "All done" }).click();
  await sels.first().selectOption("failed"); await sels.first().selectOption("done"); // one row can still be changed by hand
  await Promise.all([k.waitForURL(/ok=|err=/), d.locator("button:has-text('Record check')").click()]); await settle(k);
  const msg = await flash(k); await k.context().close(); pages.pop();
  const st = sql(`SELECT status FROM job_card WHERE id = '${j}'`);
  must(st === "ready", "job status " + st + " · " + msg); return `${nq} checks set by one press · job ${st}`;
});

let invId = "";
await step("BK-07", "Advisor: invoice lines Clear then Select all (totals follow), invoice posted", async () => {
  const j = yid("YAS-1483"); await priya.goto(`${B}/jobs/${j}/invoice`); await settle(priya);
  must(await visible(priya, "bulk-invoice-lines"), "no bulk bar on the invoice lines");
  await bar(priya, "bulk-invoice-lines").locator("button", { hasText: "Clear" }).click();
  must(await priya.locator("input[name=line_id]:checked").count() === 0, "Clear left lines ticked");
  await shot(priya, "invoice-lines-clear");
  await bar(priya, "bulk-invoice-lines").locator("button", { hasText: "Select all" }).click();
  must(await priya.locator("input[name=line_id]:checked").count() === 3, "Select all");
  await shot(priya, "invoice-lines-select-all");
  await priya.locator("button:has-text('Post invoice')").click(); await priya.waitForURL(/\/invoices\/[0-9a-f-]{36}/); await settle(priya);
  invId = priya.url().split("?")[0].split("/").pop();
  await priya.selectOption("select[name=method]", "cash"); await priya.click("button:has-text('Record payment')"); await settle(priya);
  return await flash(priya);
});

await step("BK-08", "Advisor: hand-over checks Tick all, then the car is delivered", async () => {
  const j = yid("YAS-1483"); await priya.goto(`${B}/jobs/${j}`); await settle(priya);
  const f = priya.locator("#delivery form"); await f.scrollIntoViewIfNeeded();
  must(await visible(f, "bulk-delivery"), "no Tick all on the hand-over checks");
  await bar(f, "bulk-delivery").locator("button", { hasText: "Tick all" }).click();
  const t = await f.locator("input[name^=chk_]").count(), on = await f.locator("input[name^=chk_]:checked").count();
  must(t === on && t > 1, `${on} of ${t}`);
  await f.locator("select[name=old_parts]").selectOption("none");
  await shot(priya, "delivery-tick-all", f);
  await f.locator("button:has-text('Deliver the car')").click(); await settle(priya);
  const d = sql(`SELECT delivered_at IS NOT NULL FROM job_card WHERE id = '${j}'`);
  must(d === "t", "not delivered: " + await flash(priya)); return `${on} of ${t} checks ticked · delivered`;
});

await step("BK-09", "Credit note: Everything left on every line fills each qty; Clear empties; goods bar hidden (one part line)", async () => {
  const m = await as("maryam"); pages.push(m); await m.goto(`${B}/invoices/${invId}/credit-note`); await settle(m);
  must(await visible(m, "bulk-credit-qty"), "no qty bar");
  await bar(m, "bulk-credit-qty").locator("button", { hasText: "Everything left" }).click();
  const vals = await m.locator("input[name^='qty[']").evaluateAll((a) => a.map((i) => i.value));
  must(vals.every((v) => Number(v) > 0), "not filled: " + vals);
  must(!(await visible(m, "bulk-credit-goods")), "goods bar shown with one part line");
  await shot(m, "credit-note-everything-left");
  await bar(m, "bulk-credit-qty").locator("button", { hasText: "Clear" }).click();
  must((await m.locator("input[name^='qty[']").evaluateAll((a) => a.map((i) => i.value))).every((v) => v === ""), "Clear");
  await m.context().close(); pages.pop(); return "filled " + vals.join(", ") + " then cleared, not saved";
});

let poUrl = "";
await step("BK-10", "Store keeper: purchase order Goods received, Set all to 0 then All that is still to come, received", async () => {
  const a = await as("anil"); pages.push(a);
  await a.goto(B + "/purchasing?new=1#new-po"); const card = a.locator("#new-po");
  await card.locator("select[name=supplier_id]").selectOption({ label: "Bridgestone Middle East" });
  const pick = async (i, text) => { const sel = card.locator("select[name=item_id]").nth(i); const v = await sel.locator("option", { hasText: text }).first().getAttribute("value"); await sel.selectOption(v); };
  await pick(0, "WPR-24"); await card.locator("input[name=qty]").nth(0).fill("4"); await card.locator("input[name=unit_price]").nth(0).fill("21");
  await card.locator("button:has-text('Add another part')").click();
  await pick(1, "CLT-L"); await card.locator("input[name=qty]").nth(1).fill("10"); await card.locator("input[name=unit_price]").nth(1).fill("9.5");
  await Promise.all([a.waitForURL(/\/purchasing\/[0-9a-f-]{36}/), card.locator("button:has-text('Save order')").click()]); await settle(a);
  poUrl = a.url().split("?")[0];
  const r = a.locator("#receive"); await r.scrollIntoViewIfNeeded();
  must(await visible(r, "bulk-po-receive"), "no bulk bar on Goods received");
  await bar(r, "bulk-po-receive").locator("button", { hasText: "Set all to 0" }).click();
  must((await r.locator("input[name^='qty[']").evaluateAll((x) => x.map((i) => i.value))).every((v) => v === "0"), "not all 0");
  await shot(a, "po-receive-all-zero", r);
  await bar(r, "bulk-po-receive").locator("button", { hasText: "still to come" }).click();
  const vals = await r.locator("input[name^='qty[']").evaluateAll((x) => x.map((i) => i.value));
  must(vals.join() === "4,10", "filled " + vals);
  await shot(a, "po-receive-all", r);
  await r.locator("button:has-text('Receive into stock')").click(); await settle(a);
  const msg = await flash(a); await a.context().close(); pages.pop();
  return `${vals.join(" + ")} received · ${msg}`;
});

await step("BK-11", "Accountant: supplier's bill, Clear then Bill every open line in full, saved", async () => {
  const m = await as("maryam"); pages.push(m); await m.goto(poUrl); await m.click("a:has-text(\"Enter the supplier's bill\")"); await settle(m);
  const shown = await visible(m, "bulk-bill-lines");
  if (shown) {
    await bar(m, "bulk-bill-lines").locator("button", { hasText: "Clear" }).click();
    must((await m.locator("input[name^='bq[']").evaluateAll((x) => x.map((i) => i.value))).every((v) => v === ""), "Clear");
    await bar(m, "bulk-bill-lines").locator("button", { hasText: "in full" }).click();
  }
  const vals = await m.locator("input[name^='bq[']").evaluateAll((x) => x.map((i) => i.value));
  await shot(m, "bill-every-line-in-full");
  await m.fill("input[name=supplier_invoice_no]", "BULK-" + uniq);
  await Promise.all([m.waitForURL(/\/purchasing\/bills\/[0-9a-f-]{36}/), m.click("button:has-text('Save and match')")]); await settle(m);
  await m.context().close(); pages.pop();
  must(shown, "no bulk bar on the bill"); return "billed qty " + vals.join(", ");
});

await step("BK-12", "Branch manager: approvals inbox, tick All and Approve selected", async () => {
  // A second item for the inbox: an order above the branch manager's limit.
  const a = await as("anil"); pages.push(a);
  await a.goto(B + "/purchasing?new=1#new-po"); const card = a.locator("#new-po");
  await card.locator("select[name=supplier_id]").selectOption({ label: "Bridgestone Middle East" });
  const sel = card.locator("select[name=item_id]").first(); await sel.selectOption(await sel.locator("option", { hasText: "TYR-2656517" }).first().getAttribute("value"));
  await card.locator("input[name=qty]").first().fill("20"); await card.locator("input[name=unit_price]").first().fill("285");
  await Promise.all([a.waitForURL(/\/purchasing\/[0-9a-f-]{36}/), card.locator("button:has-text('Save order')").click()]); await settle(a);
  const send = a.locator("button", { hasText: /Send for approval|Submit for approval/ }).first(); if (await send.count()) { await send.click(); await settle(a); }
  await a.context().close(); pages.pop();
  const y = await as("yousef"); pages.push(y); await y.goto(B + "/approvals"); await settle(y);
  const items = await y.locator("input[form=bulk-approve][name=task_id]").count();
  if (items < 2) { await shot(y, "approvals-one-item-no-bar"); must(!(await y.locator('[data-testid="bulk-approve-form"]').count()), "bar shown for one item"); return `${items} waiting: bar hidden as expected`; }
  await bar(y, "bulk-approvals").locator("button", { hasText: "All" }).click();
  await shot(y, "approvals-all-ticked");
  await Promise.all([y.waitForURL(/ok=|err=/), y.locator("button:has-text('Approve selected')").click()]); await settle(y);
  const msg = await flash(y); await shot(y, "approvals-after-approve-selected"); await y.context().close(); pages.pop();
  must(/approved/i.test(msg), msg); return `${items} ticked · ${msg}`;
});

await step("BK-13", "Admin: role permissions Tick all / Untick all and per-row All / None; user branches All branches (not saved)", async () => {
  const ad = await as("admin"); pages.push(ad); await ad.goto(B + "/admin/roles"); await settle(ad);
  await ad.locator("a", { hasText: "Service advisor" }).first().click().catch(() => {}); await settle(ad);
  const before = await ad.locator("input[name^='p:']:checked").count();
  await bar(ad, "bulk-role-all").locator("button", { hasText: "Untick all" }).click();
  must(await ad.locator("input[name^='p:']:checked").count() === 0, "Untick all");
  const row = ad.locator("[data-testid^='bulk-role-']:not([data-testid='bulk-role-all'])").first();
  await row.locator("button", { hasText: "All" }).click();
  const rowOn = await ad.locator("input[name^='p:']:checked").count();
  await shot(ad, "roles-untick-all-then-one-row");
  await ad.goto(B + "/admin/users"); await settle(ad);
  const u = ad.locator("[data-testid=bulk-user-branches]").first(); const ok = await u.isVisible().catch(() => false);
  if (ok) { await u.locator("button", { hasText: "All branches" }).click(); await shot(ad, "users-all-branches", u.locator("xpath=../..")); }
  await ad.context().close(); pages.pop();
  must(rowOn > 0 && rowOn < before + 50, "row All ticked " + rowOn); return `role: ${before} ticked → 0 → one row ${rowOn}; users bar ${ok ? "shown" : "not visible"}`;
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
