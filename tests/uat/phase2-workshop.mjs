// Phase 2 workshop flow in the browser: start the other work, pause, work finished, issue parts, QC fail then pass, clock correction, release on credit, delivery with signature.
// Needs the app on :3000 and a fresh demo database (npm run db:reset). Run: node tests/uat/phase2-workshop.mjs
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import { inlinePopups } from "./inline-popups.mjs";
const { chromium } = require("playwright");
const B = "http://localhost:3000", PW = "Superfix@2026", EV = process.env.EVIDENCE_DIR || "uat-evidence"; (await import("node:fs")).mkdirSync(EV, { recursive: true });
const browser = await chromium.launch();
async function as(user, vp = { width: 1366, height: 900 }) {
  const c = await browser.newContext({ viewport: vp }); await c.addInitScript(inlinePopups); const p = await c.newPage(); p.setDefaultTimeout(10000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL(`${B}/`), p.click("button:has-text('Sign in')")]); return p;
}
const settle = async (p) => { await p.waitForTimeout(1200); await p.waitForLoadState("networkidle"); };
const flash = async (p) => (await p.locator(".flash").allInnerTexts()).join(" | ");
const step = async (name, fn) => { try { const r = await fn(); console.log("PASS", name, r ?? ""); } catch (e) { console.log("FAIL", name, String(e.message).split("\n")[0]); } };
// Match the work line itself, case-sensitive: since 29 Nov every tile also shows the customer's request
// ("AC weak, battery weak"), so a plain "Battery" would match the AC gas tile as well.
const card = (p, text) => p.locator(".techjob", { hasText: new RegExp(text) });

// Since 3 Dec My jobs shows one tile per job card with all of the technician's lines on it (Clock in on all, Start the
// new work too, Pause with a reason, Work finished). The quality check is recorded by a branch user once the work is
// finished, and the job goes to quality check from the job card's next step.
const tile = (p, doc = "YAS-1484") => p.locator(".techjob", { hasText: doc }).first();
const arjun = await as("arjun", { width: 390, height: 844 });
await step("start the new work too (was: switch prompt)", async () => {
  await arjun.goto(B + "/my-jobs"); const t0 = await tile(arjun).innerText(); if (!/Not started yet/.test(t0)) throw new Error("AC gas not waiting: " + t0.slice(0, 200));
  await tile(arjun).locator("button", { hasText: /Start the new work too/ }).click(); await settle(arjun);
  const t = await tile(arjun).innerText(); if (/Not started yet/.test(t)) throw new Error("AC gas not started: " + t.slice(0, 200));
  await arjun.screenshot({ path: `${EV}/flow-switch.png` }); return await flash(arjun);
});
await step("pause needs reason then pauses", async () => {
  await tile(arjun).locator("select[name=reason]").selectOption("break"); await tile(arjun).locator("button", { hasText: /^Pause$/ }).click(); await settle(arjun);
  if (!/Paused|Break/i.test(await tile(arjun).innerText())) throw new Error("not paused");
});
await step("clock out both", async () => {
  const r = tile(arjun).locator("button", { hasText: /^Resume/ }); if (await r.count()) { await r.first().click(); await settle(arjun); }
  await tile(arjun).locator("button", { hasText: /Work finished/ }).click(); await settle(arjun);
  return (await tile(arjun).innerText()).replace(/\s+/g, " ").slice(0, 160);
});
const ramesh = await as("ramesh", { width: 390, height: 844 });
await step("ramesh clocks AC", async () => {
  await ramesh.goto(B + "/my-jobs"); await tile(ramesh).locator("button", { hasText: /^Clock in/ }).first().click(); await settle(ramesh);
  await tile(ramesh).locator("button", { hasText: /Work finished/ }).click(); await settle(ramesh); return await flash(ramesh);
});
const priya = await as("priya");
await priya.goto(B + "/jobs"); await priya.click("a:has-text('YAS-1484')"); await settle(priya); const jobUrl = priya.url();
const anil = await as("anil");
await step("issue parts", async () => { await anil.goto(jobUrl); const btns = anil.locator("button:has-text('Issue to the job')"); const n = await btns.count(); for (let i = 0; i < n; i++) { await anil.locator("button:has-text('Issue to the job')").first().click(); await settle(anil); } return `${n} issue buttons; ${await flash(anil)}`; });
await step("ready/delivered not manual", async () => { await priya.goto(jobUrl); const t = (await priya.locator(".nextstep button, .nextstep a.btn").allInnerTexts()).join(", "); if (/\bReady\b|Delivered|Hand over/.test(t)) throw new Error(t); return t.replace(/\n/g, " "); });
await step("to QC", async () => { await priya.goto(jobUrl); await priya.locator("button:visible", { hasText: /^Send to quality check/ }).first().click(); await settle(priya); return await flash(priya); });
// The quality check is recorded by a branch user (the technician cannot, job-flow-roles E2E-21).
const yousef = await as("yousef");
const qcForm = (p) => p.locator("form:has(button:has-text('Record check'))").first();
await step("QC fail", async () => {
  await yousef.goto(jobUrl); const sel = qcForm(yousef).locator("select[name^='qc[']"); const n = await sel.count();
  for (let i = 0; i < n; i++) await sel.nth(i).selectOption(i === 0 ? "failed" : "done");
  await qcForm(yousef).locator("input[name^='qcnote['], textarea[name^='qcnote[']").first().fill("Vent temp 14C, should be under 8C");
  await qcForm(yousef).locator("button:has-text('Record check')").click(); await settle(yousef); return await flash(yousef);
});
await step("technician sees QC failure", async () => { await ramesh.goto(B + "/my-jobs"); const t = await ramesh.locator("body").innerText(); if (!/Quality check failed|failed the quality check|Fix/i.test(t)) throw new Error("not shown: " + t.slice(0, 300)); await ramesh.screenshot({ path: `${EV}/flow-qcfail.png` }); });
await step("QC pass", async () => {
  await priya.goto(jobUrl); await priya.locator("button:visible", { hasText: /^Send to quality check/ }).first().click(); await settle(priya);
  await yousef.goto(jobUrl); const sel = qcForm(yousef).locator("select[name^='qc[']"); const n = await sel.count(); for (let i = 0; i < n; i++) await sel.nth(i).selectOption("done");
  const dr = qcForm(yousef).locator("select[name=delay_reason]"); if (await dr.count()) await dr.selectOption({ index: 1 });
  await qcForm(yousef).locator("button:has-text('Record check')").click(); await settle(yousef); return await flash(yousef);
});
await step("clock correction", async () => {
  await yousef.goto(jobUrl); await yousef.locator("summary:has-text('Clock events')").click();
  const f = yousef.locator("form:has(button:has-text('Correct'))").first(); await f.locator("input[name=reason]").fill("Forgot to clock out"); await f.locator("button:has-text('Correct')").click(); await settle(yousef); return await flash(yousef);
});
await step("unpaid car: released on credit with a reason (phase 3 release gate)", async () => {
  // Releasing on credit needs invoice approval rights: the Admin since the four roles (migration 046).
  const admin = await as("admin"); await admin.goto(jobUrl);
  await admin.fill("form:has(button:has-text('Release on credit')) input[name=reason]", "Fleet-style regular customer, pays on Thursday"); await admin.click("button:has-text('Release on credit')"); await settle(admin); return await flash(admin);
});
await step("deliver with signature", async () => {
  await priya.goto(jobUrl);
  for (const c of await priya.locator("form input[name^='chk_']").all()) await c.check();
  await priya.selectOption("select[name=old_parts]", "returned"); const oo = priya.locator("input[name=odometer_out]"); if (await oo.count()) await oo.fill("120415");
  const rb = priya.locator("input[name=received_by_name]"); if (await rb.count()) await rb.fill("Noura Al Hammadi");
  const box = await priya.locator("form:has(input[name^='chk_']) canvas").first().boundingBox();
  await priya.mouse.move(box.x + 20, box.y + 90); await priya.mouse.down(); for (let i = 0; i < 12; i++) await priya.mouse.move(box.x + 30 + i * 25, box.y + 40 + (i % 2) * 50); await priya.mouse.up();
  await priya.screenshot({ path: `${EV}/flow-deliver-form.png`, fullPage: true });
  await priya.click("button:has-text('Deliver the car')"); await settle(priya);
  const t = await priya.locator("body").innerText(); if (!/Delivered|Handed over/.test(t) || !/Noura/.test(t)) throw new Error(await flash(priya));
  await priya.screenshot({ path: `${EV}/flow-delivered.png`, fullPage: true }); return await flash(priya);
});
await browser.close();
