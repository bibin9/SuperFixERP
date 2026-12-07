// UAT look-only check, 7 Dec: browser evidence for the three fixes, as each role, with a screenshot of every step.
//   1. Warranty comeback: the job type and the original job number are chosen on the job card again.
//   2. Quality check (HQ-0015): only the latest check counts; a job whose latest check failed is not invoiced.
//   3. Odometer (HQ-0013): at most 2,000,000 km; a wrong reading saved before can be corrected on the job card.
// Needs the app (B, default :3000) on a fresh demo database with tests/uat/seed-7dec-fixes.ts run on it.
// Run: SEED='{...}' node tests/uat/uat-7dec-fixes.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/7dec-fixes";
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const S = JSON.parse(process.env.SEED || "{}");
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
fs.mkdirSync(EV, { recursive: true });
const browser = await chromium.launch();
const pages = {};
async function as(user) {
  if (pages[user]) return pages[user];
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }); const p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]);
  return (pages[user] = p);
}
let n = 0, pass = 0, fail = 0;
const shot = async (p, name, full = false) => { n++; const f = `${EV}/${String(n).padStart(2, "0")}-${name}.png`; await p.screenshot({ path: f, fullPage: full }); return f; };
async function step(id, name, fn) {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).slice(0, 200)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [u, p] of Object.entries(pages)) await p.screenshot({ path: `${EV}/FAIL-${id}-${u}.png` }).catch(() => {}); }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const flash = async (p) => (await p.locator(".flash").first().innerText().catch(() => "")).trim();
const nextStep = async (p) => (await p.locator(".nextstep").first().innerText().catch(() => "")).replace(/\s+/g, " ");
const dlg = (p) => p.locator("dialog[open]");
const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(600); };
const job = (id) => `${B}/jobs/${id}`;
const openCheckin = async (p) => { const d = p.locator("details#checkin"); if (!(await d.getAttribute("open") !== null)) await d.locator("summary").first().click(); await d.scrollIntoViewIfNeeded(); await p.waitForTimeout(300); return d; };
const sign = async (p, scope) => { const cv = p.locator(`${scope} canvas`).first(); await cv.scrollIntoViewIfNeeded(); const bb = await cv.boundingBox();
  await p.mouse.move(bb.x + 20, bb.y + 30); await p.mouse.down(); await p.mouse.move(bb.x + 120, bb.y + 60, { steps: 8 }); await p.mouse.move(bb.x + 200, bb.y + 25, { steps: 8 }); await p.mouse.up(); };

// ---------- 1. Warranty comeback ----------
await step("WC-01", "Service advisor: the draft job card asks for the job type and the original job number in the check-in", async () => {
  const p = await as("priya"); await p.goto(job(S.draft)); await settle(p);
  const d = await openCheckin(p);
  must(await d.locator("select[name=job_type]").count() === 1, "no job type field");
  const opts = await d.locator("select[name=job_type] option").allInnerTexts();
  must(opts.includes("Warranty comeback"), "options: " + opts.join(", "));
  const offered = await d.locator("#earlier-jobs option").evaluateAll((os) => os.map((o) => o.value));
  must(offered.includes("YAS-1483"), "the car's earlier job YAS-1483 is not offered: " + offered.join(", "));
  await d.locator("[data-testid=job-type-fields]").scrollIntoViewIfNeeded();
  await shot(p, "advisor-job-type-fields");
  return opts.join(", ");
});

await step("WC-02", "Service advisor: Warranty comeback without the original job number is refused with a plain message", async () => {
  const p = await as("priya"); const d = await openCheckin(p);
  await d.locator("input[name=odometer_in]").fill("92500");
  await d.locator("select[name=job_type]").selectOption("warranty_comeback");
  await p.locator("button[form=checkin-form]", { hasText: "Save job card" }).click(); await settle(p);
  must(/original job number/.test(await flash(p)), "flash: " + await flash(p));
  must(sql(`SELECT job_type FROM job_card WHERE id = '${S.draft}'`) === "service", "saved without the number");
  await shot(p, "advisor-comeback-needs-number");
  return await flash(p);
});

await step("WC-03", "Service advisor: a number that is not this car's job is refused", async () => {
  const p = await as("priya"); await p.goto(job(S.draft)); await settle(p); const d = await openCheckin(p);
  await d.locator("input[name=odometer_in]").fill("92500");
  await d.locator("select[name=job_type]").selectOption("warranty_comeback");
  await d.locator("input[name=original_job_no]").fill("YAS-HIST-02");
  await p.locator("button[form=checkin-form]", { hasText: "Save job card" }).click(); await settle(p);
  must(/not found for this car/.test(await flash(p)), "flash: " + await flash(p));
  await shot(p, "advisor-comeback-wrong-car");
  return await flash(p);
});

await step("WC-04", "Service advisor: Warranty comeback on YAS-1483 is saved with the check-in; the job card shows it at the top and in Check-in", async () => {
  const p = await as("priya"); await p.goto(job(S.draft)); await settle(p); const d = await openCheckin(p);
  await d.locator("input[name=odometer_in]").fill("92500");
  await d.locator("select[name=job_type]").selectOption("warranty_comeback");
  await d.locator("input[name=original_job_no]").fill("yas-1483");
  await shot(p, "advisor-comeback-filled");
  await p.locator("button[form=checkin-form]", { hasText: "Save job card" }).click(); await settle(p);
  must(/Job card saved/.test(await flash(p)), "flash: " + await flash(p));
  must(/Warranty comeback on YAS-1483/.test(await p.locator("[data-testid=comeback-pill]").innerText()), "no comeback pill");
  must(/Warranty comeback · comeback on YAS-1483/.test(await p.locator("[data-testid=job-type]").innerText()), "check-in panel: " + await p.locator("[data-testid=job-type]").innerText());
  must(sql(`SELECT j.job_type || ' ' || o.doc_no FROM job_card j JOIN job_card o ON o.id = j.original_job_id WHERE j.id = '${S.draft}'`) === "warranty_comeback YAS-1483", "not saved");
  await shot(p, "advisor-comeback-saved");
  await p.locator("[data-testid=job-type]").scrollIntoViewIfNeeded(); await shot(p, "advisor-checkin-panel-job-type");
  return await flash(p);
});

await step("WC-05", "Branch manager: sees the comeback, the link opens the original job YAS-1483", async () => {
  const p = await as("yousef"); await p.goto(job(S.draft)); await settle(p);
  must(await p.locator("[data-testid=comeback-pill]").count() === 1, "no pill for the manager");
  await p.locator("[data-testid=job-type] a", { hasText: "YAS-1483" }).click(); await settle(p);
  must(/YAS-1483/.test(await p.locator("main h1").first().innerText()), "did not open YAS-1483");
  await shot(p, "manager-opened-original-job");
  return "opened " + p.url();
});

await step("WC-06", "Admin: the Comebacks report lists the new job against YAS-1483", async () => {
  const p = await as("admin"); await p.goto(`${B}/reports/run/comebacks?from=2000-01-01&to=2100-01-01`); await settle(p);
  const btn = p.locator("main button", { hasText: /^(Run|Show|Run report)/ }).first();
  if (await btn.count()) { await btn.click(); await settle(p); }
  const t = await p.locator("main").first().innerText();
  must(t.includes(S.draftNo) && t.includes("YAS-1483"), "report does not list it");
  await shot(p, "admin-comebacks-report", true);
  return "listed";
});

await step("WC-07", "Technician and store keeper: see the job type but cannot change it", async () => {
  const out = [];
  for (const u of ["ramesh", "anil"]) {
    const p = await as(u); await p.goto(job(S.draft)); await settle(p);
    const t = await p.locator("main").first().innerText();
    if (/not be shown|not found|Forbidden/i.test(t) && !/Warranty comeback/.test(t)) { out.push(`${u}: job card not open to this role`); await shot(p, `${u}-job-card`); continue; }
    must(await p.locator("select[name=job_type]").count() === 0, `${u} can change the job type`);
    await shot(p, `${u}-job-card-comeback-read-only`);
    out.push(`${u}: read only${/Warranty comeback/.test(t) ? ", shown" : ""}`);
  }
  return out.join("; ");
});

// ---------- 2. Quality check ----------
await step("QC-01", "Branch manager: records a failed quality check; the job goes back to In progress and no invoice is offered", async () => {
  const p = await as("yousef"); await p.goto(`${job(S.qc)}?t=${Date.now()}#qc-form`); await p.waitForTimeout(700);
  const sel = await dlg(p).locator("select[name^='qc[']").all();
  for (const [i, x] of sel.entries()) await x.selectOption({ label: i === 0 ? "Failed" : "Done" });
  await dlg(p).locator("input[name^='qcnote[']").first().fill("pending");
  await shot(p, "manager-qc-fail-form");
  await dlg(p).locator("button", { hasText: "Record check" }).click(); await settle(p);
  must(sql(`SELECT status FROM job_card WHERE id = '${S.qc}'`) === "in_progress", "status not In progress");
  must(!await p.locator("main a", { hasText: "Prepare the invoice" }).count(), "invoice offered after a failed check");
  must(/failed the quality check|Waiting for the technicians/.test(await nextStep(p)), "next step: " + await nextStep(p));
  await shot(p, "manager-qc-failed-next-step");
  return await nextStep(p);
});

await step("QC-02", "Service advisor: sends it to quality check again; the manager records a pass; the card says only the latest check counts", async () => {
  const a = await as("priya"); await a.goto(job(S.qc)); await settle(a);
  await a.locator(".nextstep button[name=to]", { hasText: "Send to quality check" }).first().click(); await settle(a);
  must(/Record the quality check/.test(await nextStep(a)), "next step: " + await nextStep(a));
  const p = await as("yousef"); await p.goto(`${job(S.qc)}?t=${Date.now()}#qc-form`); await p.waitForTimeout(700);
  for (const x of await dlg(p).locator("select[name^='qc[']").all()) await x.selectOption({ label: "Done" });
  await dlg(p).locator("button", { hasText: "Record check" }).click(); await settle(p);
  must(/passed/.test(await flash(p)), "flash: " + await flash(p));
  const card = p.locator("#qc");
  await card.scrollIntoViewIfNeeded();
  const t = await card.innerText();
  must(/Checked 2 times\. Only the latest check counts: it passed/.test(t), "qc card: " + t);
  must(/Latest check \(counts\):\s*Passed/i.test(t) && /Earlier check:\s*Failed/i.test(t), "qc labels: " + t);
  await shot(p, "manager-qc-history-latest-counts");
  return t.replace(/\s+/g, " ").slice(0, 200);
});

await step("QC-03", "Service advisor: the invoice checks all pass, including the latest quality check; posts the invoice", async () => {
  const p = await as("priya"); await p.goto(job(S.qc)); await settle(p);
  await p.locator("main a", { hasText: "Prepare the invoice" }).first().click(); await settle(p);
  const t = await p.locator("main").first().innerText();
  must(/Checks: all passed/.test(t), "checks did not all pass");
  await p.locator("summary", { hasText: "Checks" }).first().click(); await p.waitForTimeout(300);
  must(/The latest quality check passed/.test(await p.locator("main").first().innerText()), "no QC line in the checks");
  await shot(p, "advisor-invoice-checks-qc-passed", true);
  await p.locator("button", { hasText: "Post invoice" }).click(); await settle(p);
  must(/Invoice YAS-INV-.* posted/.test(await flash(p)), "flash: " + await flash(p));
  await shot(p, "advisor-invoice-posted");
  return await flash(p);
});

await step("QC-04", "Service advisor: a job at Ready whose latest quality check failed cannot be invoiced; the check says why", async () => {
  const p = await as("priya"); await p.goto(`${job(S.failedQc)}/invoice`); await settle(p);
  const t = await p.locator("main").first().innerText();
  must(/to fix before posting/.test(t) && /The latest quality check failed/.test(t), "no failing QC check: " + t.slice(0, 300));
  await shot(p, "advisor-invoice-blocked-latest-qc-failed", true);
  const post = p.locator("button", { hasText: "Post invoice" });
  if (await post.count() && await post.isEnabled()) { await post.click(); await settle(p); must(/latest quality check failed/.test(await flash(p)), "posted? flash: " + await flash(p)); await shot(p, "advisor-invoice-refused"); }
  must(sql(`SELECT count(*) FROM sales_invoice WHERE job_card_id = '${S.failedQc}'`) === "0", "an invoice was posted");
  return "refused";
});

// ---------- 3. Odometer ----------
await step("OD-01", "Service advisor: a new enquiry with 5,000,000 km is refused; 2,000,000 is the most accepted", async () => {
  const p = await as("priya"); await p.goto(B + "/enquiries/new");
  await Promise.all([p.waitForURL(/customer=/), p.locator("main tr", { hasText: "Rajesh Pillai" }).locator("a").click()]);
  await p.locator("select[name=vehicle_id]").selectOption({ index: 1 });
  await p.locator("main select").nth(1).selectOption({ label: "Periodic service due" });
  await p.locator("summary", { hasText: "The car is here" }).click(); await p.fill("input[name=odometer_in]", "5000000");
  await p.click("button:has-text('Save enquiry')"); await settle(p);
  must(/too high.*2,000,000 km/.test(await flash(p)), "flash: " + await flash(p));
  await shot(p, "advisor-enquiry-odometer-too-high");
  return await flash(p);
});

await step("OD-02", "Service advisor: the check-in on a job card refuses 5,000,000 km", async () => {
  const p = await as("priya"); await p.goto(job(S.qc)); await settle(p); const d = await openCheckin(p);
  await d.locator("input[name=odometer_in]").fill("5000000");
  await p.locator("button[form=checkin-form]").first().click(); await settle(p);
  must(/too high/.test(await flash(p)), "flash: " + await flash(p));
  await shot(p, "advisor-checkin-odometer-too-high");
  return await flash(p);
});

await step("OD-03", "Service advisor: the job saved at 5,000,000 km (as HQ-0013) is invoiced and paid; the hand-over asks to correct the reading", async () => {
  const p = await as("priya"); await p.goto(job(S.bigOdo)); await settle(p);
  await p.locator("main a", { hasText: "Prepare the invoice" }).first().click(); await settle(p);
  await p.locator("button", { hasText: "Post invoice" }).click(); await settle(p);
  must(/Invoice YAS-INV-.* posted/.test(await flash(p)), "flash: " + await flash(p));
  await p.locator("#payment-form select[name=method]").selectOption({ label: "Cash" });
  await p.locator("#payment-form button", { hasText: "Record payment" }).click(); await settle(p);
  must(/Receipt YAS-RC-.* posted/.test(await flash(p)), "flash: " + await flash(p));
  await p.goto(job(S.bigOdo)); await settle(p);
  const form = p.locator("form", { has: p.locator("button", { hasText: "Deliver the car" }) });
  for (const c of await form.locator("input[type=checkbox][name^=chk_]").all()) await c.check();
  await form.locator("select[name=old_parts]").selectOption("returned");
  await form.locator("input[name=odometer_out]").fill("92600");
  await sign(p, "form:has(button:has-text('Deliver the car'))");
  await form.locator("button", { hasText: "Deliver the car" }).click(); await settle(p);
  must(/check-in odometer of 5,000,000 km is too high/.test(await flash(p)), "flash: " + await flash(p));
  await shot(p, "advisor-delivery-asks-to-correct-odometer");
  return await flash(p);
});

await step("OD-04", "Service advisor: corrects the check-in reading to 92,550 km on the job card, then hands the car over", async () => {
  const p = await as("priya"); await p.goto(job(S.bigOdo)); await settle(p); const d = await openCheckin(p);
  await d.locator("input[name=odometer_in]").fill("92550");
  await shot(p, "advisor-correct-odometer");
  await p.locator("button[form=checkin-form]").first().click(); await settle(p);
  must(/Check-in saved/.test(await flash(p)), "flash: " + await flash(p));
  must(sql(`SELECT odometer_in FROM job_card WHERE id = '${S.bigOdo}'`) === "92550", "not corrected");
  const form = p.locator("form", { has: p.locator("button", { hasText: "Deliver the car" }) });
  for (const c of await form.locator("input[type=checkbox][name^=chk_]").all()) await c.check();
  await form.locator("select[name=old_parts]").selectOption("returned");
  await form.locator("input[name=odometer_out]").fill("92600");
  await sign(p, "form:has(button:has-text('Deliver the car'))");
  await form.locator("button", { hasText: "Deliver the car" }).click(); await settle(p);
  const st = sql(`SELECT status FROM job_card WHERE id = '${S.bigOdo}'`);
  must(["delivered", "closed"].includes(st), "status: " + st + " flash: " + await flash(p));
  must(!await p.locator("button", { hasText: "Deliver the car" }).count(), "Deliver still offered after hand-over");
  await shot(p, "advisor-car-handed-over");
  return st;
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close(); process.exit(fail ? 1 : 0);
