// The "Next step" box through one whole job, as a first-time user (UAT feedback, 1 Dec 2026: "I don't know
// what to do next on the job card"). Walk-in customer approves at the counter without a WhatsApp message,
// a discount is turned down by the manager, extra work is quoted on the running job, a technician opens the
// job card, quality check fails then passes on a late job, the invoice is posted, and a credit customer's car
// is handed over before payment. Needs the app on :3000, a fresh demo database and psql access to it.
// Run: node tests/uat/next-steps.mjs
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = "http://localhost:3000", PW = "Superfix@2026", EV = process.env.EVIDENCE_DIR || "uat-evidence"; fs.mkdirSync(EV, { recursive: true });
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
const browser = await chromium.launch();
async function as(user, viewport = { width: 1366, height: 900 }) {
  const c = await browser.newContext({ viewport }); const p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]); return p;
}
const open = (p) => p.locator("dialog[open]");
const pop = async (p, label) => { await p.locator("button[data-popup], button[data-quickadd]", { hasText: label }).first().click(); await open(p).first().waitFor(); return open(p).first(); };
const closed = (p) => open(p).first().waitFor({ state: "detached", timeout: 15000 });
const next = (p) => p.locator(".nextstep .nextrow h2").innerText();
// Waits until the Next step title matches (the page refreshes after a server action).
const until = async (p, re) => { for (let i = 0; i < 40; i++) { const t = await next(p).catch(() => ""); if (re.test(t)) return t; await p.waitForTimeout(250); } throw new Error(`next step is "${await next(p)}", expected ${re}`); };
const box = (p) => p.locator(".nextstep .nextrow").innerText();
const shot = (p, n) => p.screenshot({ path: `${EV}/NS-${n}.png`, fullPage: false });
let pass = 0, fail = 0, priya;
const step = async (id, name, fn) => {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ?? ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message).split("\n")[0]); await priya?.screenshot({ path: `${EV}/FAIL-${id}.png` }).catch(() => {}); }
};
const must = (c, m) => { if (!c) throw new Error(m); };
const uniq = String(Date.now()).slice(-7);
// A valid Emirates ID for this run: 784-1990-<uniq>-<Luhn check digit>.
const eid = (() => { const b = "7841990" + uniq; let sum = 0; for (let i = 0; i < b.length; i++) { let d = Number(b[b.length - 1 - i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; } return b + ((10 - (sum % 10)) % 10); })();
const reload = async (p) => { await p.goto(p.url().split("?")[0].split("#")[0]); };

priya = await as("priya"); let enqUrl = "", jobUrl = "", custId = "";

await step("NS-01", "Walk-in: enquiry for a new customer and car, labour added", async () => {
  await priya.goto(B + "/enquiries/new"); let d = await pop(priya, "+ New customer");
  await d.locator("select[name=title]").selectOption({ index: 1 }); await d.locator("input[name=first_name]").fill("Walkin"); await d.locator("input[name=last_name]").fill("Next" + uniq);
  await d.locator("input[name=mobile]").fill("050" + uniq); await d.locator("select[name=id_type]").selectOption({ index: 1 }); await d.locator("input[name=id_number]").fill(eid);
  await d.locator("button:has-text('Save and use it')").click(); await priya.waitForURL(/customer=/);
  custId = new URL(priya.url()).searchParams.get("customer");
  d = await pop(priya, "+ New car");
  await d.locator("select[name=plate_code]").selectOption("5"); await d.locator("input[name=plate_number]").fill(uniq.slice(-5));
  await d.locator("input[name=make]").fill("Nissan"); await d.locator("input[name=model]").fill("Patrol"); await d.locator("input[name=model_year]").fill("2020");
  await d.locator("input[name=vin_missing_reason]").fill("Not on the card"); await d.locator("button:has-text('Save and use it')").click(); await closed(priya);
  await priya.fill("[name=service_asked]", "Service"); await priya.fill("input[name=follow_up_at]", "2026-12-25T10:00"); await priya.fill("input[name=odometer_in]", "60000");
  await priya.click("button:has-text('Save enquiry')"); await priya.waitForURL(/\/enquiries\/[0-9a-f-]{36}/); enqUrl = priya.url().split("?")[0];
  must(/Add the work/.test(await next(priya)), "next step " + await next(priya));
  d = await pop(priya, "+ Add labour"); await d.locator("button:has-text('Add labour')").click(); await closed(priya); await until(priya, /Save the quotation/);
  return await next(priya);
});

await step("NS-02", "Discount above the advisor's limit: next step says a manager must approve", async () => {
  await priya.fill("#quote input[name=doc_discount]", "60"); await priya.click("#quote button:has-text('Save quotation')"); await until(priya, /Waiting for manager approval/);
  must(/Approvals/.test(await box(priya)), "no word on where it is approved: " + await box(priya));
  await shot(priya, "02-manager-approval");
  return await box(priya);
});

await step("NS-03", "Manager turns it down: advisor is told to change it and save again, with the reason", async () => {
  const yousef = await as("yousef"); await yousef.goto(B + "/approvals");
  const row = yousef.locator("div", { hasText: "Discount" }).filter({ has: yousef.locator("button:has-text('Reject')") }).last();
  await row.locator("input[name=comment], textarea[name=comment]").first().fill("Too much, 5% at most");
  await row.locator("button:has-text('Reject')").first().click(); await yousef.waitForURL(/ok=|err=/); await yousef.context().close();
  await reload(priya);
  const t = await next(priya), b = await box(priya);
  must(/Change the quotation and save it again/.test(t), "next step " + t);
  must(/Too much, 5% at most/.test(b), "rejection reason not shown: " + b);
  must(!/Send/.test(t), "still says send");
  await shot(priya, "03-rejected");
  // Change it: no overall discount this time.
  await priya.fill("#quote input[name=doc_discount]", ""); await priya.click("#quote button:has-text('Save new revision')"); await until(priya, /Send the quotation/);
  return b;
});

await step("NS-04", "Customer at the counter says yes: record it without sending WhatsApp first", async () => {
  must(await priya.locator(".nextstep a:has-text('Customer is here')").count() === 1, "no counter answer button in Next step");
  await shot(priya, "04-send-or-record");
  await priya.locator(".nextstep a:has-text('Customer is here')").click(); const d = open(priya).first(); await d.waitFor();
  must(/do not need to send/.test(await d.innerText()), "popup does not say WhatsApp is not needed");
  await d.locator("button:has-text('Record answer')").click(); await closed(priya); await until(priya, /Create the job card/);
  const qs = sql(`SELECT q.status || ' ' || (q.sent_at IS NOT NULL) FROM quotation q JOIN enquiry e ON e.id = q.enquiry_id WHERE e.id = '${enqUrl.split("/").pop()}' ORDER BY revision DESC LIMIT 1`);
  must(qs === "approved true", "quotation state " + qs);
  const d2 = await pop(priya, "Create job card"); await d2.locator("button:has-text('Create job card')").click(); await priya.waitForURL(/\/jobs\//); jobUrl = priya.url().split("?")[0];
  return qs;
});

await step("NS-05", "Popup closed with Esc opens again from the same next-step button", async () => {
  must(/Assign technicians/.test(await next(priya)), "next step " + await next(priya));
  await priya.locator(".nextstep a:has-text('Assign technicians')").click(); await open(priya).first().waitFor();
  await priya.keyboard.press("Escape"); await closed(priya);
  await priya.locator(".nextstep a:has-text('Assign technicians')").click(); const d = open(priya).first(); await d.waitFor({ timeout: 5000 });
  await d.locator("input[name=technician_id]").first().check(); await d.locator("button:has-text('Save technicians')").click(); await closed(priya); await until(priya, /Start the work/);
  return "opened twice";
});

await step("NS-06", "A technician opening the job card is told what to do and where", async () => {
  const tech = sql(`SELECT u.username FROM job_assignment a JOIN job_line l ON l.id = a.job_line_id JOIN app_user u ON u.id = a.technician_id WHERE l.job_card_id = '${jobUrl.split("/").pop()}' LIMIT 1`);
  const t = await as(tech); await t.goto(jobUrl);
  const b = await box(t); must(/Who does this/.test(b) && /Clock in on My jobs/.test(b), "technician box: " + b);
  await shot(t, "06-technician"); await t.context().close(); return `${tech}: ${b.replace(/\s+/g, " ")}`;
});

await step("NS-07", "Extra work on a running job: quote it, then send it, then the answer (not 'waiting' too early)", async () => {
  await priya.locator(".nextstep button:has-text('Start work')").click(); await until(priya, /Send to quality check/);
  const d = await pop(priya, "+ Add labour"); await d.locator("select[name=service_id]").selectOption({ index: 2 }); await d.locator("button:has-text('Add labour')").click(); await closed(priya); await until(priya, /Quote the extra work/);
  await shot(priya, "07-quote-extra");
  await priya.click("#quote button:has-text('Save new revision')"); await until(priya, /Send the extra work to the customer/);
  await priya.click("#quote button:has-text('Prepare approval message')"); await priya.waitForURL(/msg=/); await reload(priya);
  must(/Wait for the customer's answer/.test(await next(priya)), "after sending: " + await next(priya));
  await priya.locator(".nextstep a:has-text('Record the answer')").click(); const r = open(priya).first(); await r.waitFor();
  await r.locator("select[name=channel]").selectOption("in_person"); await r.locator("button:has-text('Record answer')").click(); await closed(priya);
  // Approved extra work with nobody on it is not on any technician's My jobs: Next step asks to assign it first.
  await until(priya, /Assign the extra work/);
  await priya.locator(".nextstep a:has-text('Assign technicians')").click(); const a = open(priya).first(); await a.waitFor();
  await a.locator("input[name=technician_id]").first().check(); await a.locator("button:has-text('Save technicians')").click(); await closed(priya); await until(priya, /Send to quality check/);
  return await next(priya);
});

await step("NS-08", "Quality check fails: next step says what failed", async () => {
  await priya.locator(".nextstep button:has-text('Send to quality check')").click(); await until(priya, /Record the quality check/);
  const k = await as("khalid"); await k.goto(jobUrl + "#qc-form"); const d = open(k).first(); await d.waitFor();
  const sels = d.locator("select[name^='qc[']"); const n = await sels.count();
  for (let i = 0; i < n; i++) await sels.nth(i).selectOption(i === 0 ? "failed" : "done");
  await d.locator("input[name^='qcnote[']").first().fill("Oil level low"); await d.locator("button:has-text('Record check')").click(); await k.waitForURL(/ok=|err=/); await k.context().close();
  await reload(priya); const b = await box(priya);
  must(/Fix what failed the quality check/.test(b) && /Oil level low/.test(b), "after fail: " + b);
  await shot(priya, "08-qc-failed"); return b.replace(/\s+/g, " ");
});

await step("NS-09", "Late job at quality check: the delay reason is chosen in the quality check form", async () => {
  await priya.locator(".nextstep button:has-text('Send to quality check')").click(); await until(priya, /Record the quality check/);
  sql(`UPDATE job_card SET promised_at = now() - interval '1 hour', delay_reason = NULL WHERE id = '${jobUrl.split("/").pop()}'`);
  const k = await as("khalid"); await k.goto(jobUrl);
  must(/delay reason/.test(await box(k)), "hint does not mention the delay reason: " + await box(k));
  await k.locator(".nextstep a:has-text('Record the quality check')").click(); const d = open(k).first(); await d.waitFor();
  const sels = d.locator("select[name^='qc[']"); const n = await sels.count();
  for (let i = 0; i < n; i++) await sels.nth(i).selectOption("done");
  await d.locator("select[name=delay_reason]").selectOption({ index: 1 }); await shot(k, "09-qc-late");
  await d.locator("button:has-text('Record check')").click(); await k.waitForURL(/ok=/); await k.context().close();
  await reload(priya); must(/Prepare the invoice/.test(await next(priya)), "after pass: " + await next(priya));
  return sql(`SELECT status || ' / ' || delay_reason FROM job_card WHERE id = '${jobUrl.split("/").pop()}'`);
});

await step("NS-10", "Cash customer after the invoice: take payment, and the car leaves once paid", async () => {
  await priya.locator(".nextstep a:has-text('Prepare the invoice')").click(); await priya.waitForURL(/\/invoice/);
  await priya.locator("button:has-text('Post invoice')").click(); await priya.waitForURL(/\/invoices\/[0-9a-f-]{36}/); await priya.goto(jobUrl);
  const b = await box(priya); must(/Take payment/.test(await next(priya)) && /released on credit|release it on credit/.test(b), "cash: " + b);
  return b.replace(/\s+/g, " ");
});

await step("NS-11", "Credit customer after the invoice: hand the car over now, invoice paid later", async () => {
  sql(`UPDATE customer SET payment_terms_days = 30, credit_limit = 100000 WHERE id = '${custId}'`);
  await reload(priya); const b = await box(priya);
  must(/Hand the car over/.test(await next(priya)) && /credit terms/.test(b), "credit: " + b);
  must(await priya.locator(".nextstep .steps .on").innerText().then((t) => /Handed over/.test(t)), "stage bar does not point at hand-over");
  await shot(priya, "11-credit-handover"); return b.replace(/\s+/g, " ");
});

await step("NS-12", "Credit customer's car handed over: next step is the payment, then the job closes when paid", async () => {
  await priya.locator(".nextstep a:has-text('Open delivery')").click();
  const f = priya.locator("#delivery form"); const boxes = f.locator("input[type=checkbox]"); const n = await boxes.count();
  for (let i = 0; i < n; i++) await boxes.nth(i).check();
  await f.locator("select[name=old_parts]").selectOption("none"); await f.locator("input[name=received_by_name]").fill("Walkin");
  await f.locator("button:has-text('Deliver the car')").click(); await until(priya, /Take payment/);
  const b = await box(priya); must(!/release it on credit|leaves once/.test(b), "still talks about letting the car go: " + b);
  return b.replace(/\s+/g, " ");
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
