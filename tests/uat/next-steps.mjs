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
import { addLine, answerAll, assign, issueAll, dlg, settle } from "./flow.mjs";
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
const next = (p) => p.locator(".nextstep h2").first().innerText();
// Waits until the Next step title matches (the page refreshes after a server action).
const until = async (p, re) => { for (let i = 0; i < 40; i++) { const t = await next(p).catch(() => ""); if (re.test(t)) return t; await p.waitForTimeout(250); } throw new Error(`next step is "${await next(p)}", expected ${re}`); };
const box = (p) => p.locator(".nextstep").first().innerText();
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

// Today's screens (UAT 2 to 7 Dec): the quotation has its own page, lines are added in the table, the customer's
// yes opens a draft job card that is checked in, discounts go to the Admin, the quality check is recorded by a
// branch user once the work is finished, and the next step's buttons sit at the bottom of the page.
const jid = () => jobUrl.split("/").pop();
const btn = (p, re) => p.locator("main a:visible, main button:visible", { hasText: re }).first();
await step("NS-01", "Walk-in: enquiry for a new customer and car, work added on the quotation", async () => {
  await priya.goto(B + "/enquiries/new"); let d = await pop(priya, "+ New customer");
  await d.locator("select[name=title]").selectOption({ index: 1 }); await d.locator("input[name=first_name]").fill("Walkin"); await d.locator("input[name=last_name]").fill("Next" + uniq);
  await d.locator("input[name=mobile]").fill("050" + uniq); await d.locator("select[name=id_type]").selectOption({ index: 1 }); await d.locator("input[name=id_number]").fill(eid);
  await d.locator("button:has-text('Save and use it')").click(); await priya.waitForURL(/customer=/);
  custId = new URL(priya.url()).searchParams.get("customer");
  d = await pop(priya, "+ New car");
  await d.locator("select[name=plate_code]").selectOption({ index: 1 }); await d.locator("input[name=plate_number]").fill(uniq.slice(-5));
  await d.locator("select[name=make]").selectOption("Nissan"); await d.locator("select[name=model]").selectOption("Patrol"); await d.locator("input[name=model_year]").fill("2020");
  await d.locator("input[name=vin_missing_reason]").fill("Not on the card"); await d.locator("button:has-text('Save and use it')").click(); await closed(priya);
  await priya.selectOption("select[aria-label='Choose a complaint']", { label: "Periodic service due" }); await priya.fill("input[name=follow_up_at]", "2026-12-25T10:00");
  if (await priya.locator("select[name=source] option").count() > 1) await priya.selectOption("select[name=source]", { index: 1 });
  await priya.click("button:has-text('Save enquiry')"); await priya.waitForURL(/\/enquiries\/[0-9a-f-]{36}/); enqUrl = priya.url().split("?")[0];
  must(/Create the quotation/.test(await next(priya)), "next step " + await next(priya));
  await Promise.all([priya.waitForURL(/\/quotations\//), priya.click("button:has-text('Create quotation')")]); await settle(priya);
  must(/Add the work|Save the quotation/.test(await next(priya)), "next step on the new quotation " + await next(priya));
  await addLine(priya, "Wheel alignment", { concern: "Periodic service due" }); await until(priya, /Save the quotation/);
  return await next(priya);
});

await step("NS-02", "Discount above the advisor's limit: next step says a manager must approve", async () => {
  await priya.locator("#save-quote summary", { hasText: "Overall discount" }).click(); // A third off the work quoted is above the advisor's limit whatever the lines (the complaint may bring a service package).
  const disc = (Number(sql(`SELECT coalesce(sum(qty * unit_price), 0) FROM job_line WHERE enquiry_id = '${enqUrl.split("/").pop()}' AND NOT removed`)) / 3).toFixed(2);
  await priya.fill("#save-quote input[name=doc_discount]", disc);
  await priya.click("#save-quote button:has-text('Save quotation')"); await until(priya, /Waiting for manager approval/);
  must(/Approvals/.test(await box(priya)), "no word on where it is approved: " + await box(priya));
  await shot(priya, "02-manager-approval");
  return (await box(priya)).replace(/\s+/g, " ");
});

await step("NS-03", "Admin turns it down: advisor is told to change it and save again, with the reason", async () => {
  const admin = await as("admin"); await admin.goto(B + "/approvals");
  const qno = sql(`SELECT q.doc_no FROM quotation q WHERE q.enquiry_id = '${enqUrl.split("/").pop()}' ORDER BY revision DESC LIMIT 1`);
  const row = admin.locator("main div").filter({ hasText: qno }).filter({ has: admin.locator("button:has-text('Reject')") }).last();
  await row.locator("form input[name=comment]").last().fill("Too much, 5% at most");
  await row.locator("button:has-text('Reject')").first().click(); await admin.waitForURL(/ok=|err=/); await admin.context().close();
  await reload(priya);
  const t = await next(priya), b = await box(priya);
  must(/Change the quotation and save it again/.test(t), "next step " + t);
  must(/Too much, 5% at most/.test(b), "rejection reason not shown: " + b);
  must(!/Send/.test(t), "still says send");
  await shot(priya, "03-rejected");
  // Change it: no overall discount this time.
  await priya.locator("#save-quote summary", { hasText: "Overall discount" }).click().catch(() => {}); await priya.fill("#save-quote input[name=doc_discount]", "0");
  await priya.click("#save-quote button:has-text('Save quotation')"); await until(priya, /Send the quotation/);
  return b.replace(/\s+/g, " ").slice(0, 200);
});

await step("NS-04", "Customer at the counter says yes: record it without sending WhatsApp first; the draft job card opens", async () => {
  must(await priya.locator("a:visible", { hasText: "Customer is here" }).count() >= 1, "no counter answer button");
  await shot(priya, "04-send-or-record");
  await priya.locator("a:visible", { hasText: "Customer is here" }).first().click(); const d = dlg(priya); await d.waitFor();
  must(/do not need to send/.test(await d.innerText()), "popup does not say WhatsApp is not needed");
  await Promise.all([priya.waitForURL(/\/jobs\/[0-9a-f-]{36}/), answerAll(priya)]); jobUrl = priya.url().split("?")[0].split("#")[0];
  const qs = sql(`SELECT q.status FROM quotation q JOIN enquiry e ON e.id = q.enquiry_id WHERE e.id = '${enqUrl.split("/").pop()}' ORDER BY revision DESC LIMIT 1`);
  must(qs === "approved", "quotation state " + qs);
  must(/complete the job card when the car arrives/i.test(await next(priya)), "draft job next step " + await next(priya));
  await priya.fill("#checkin-form input[name=odometer_in]", "60000"); await priya.click("button:has-text('Save job card')"); await settle(priya);
  return qs + "; " + await next(priya);
});

await step("NS-05", "Popup closed with Esc opens again from the same next-step button", async () => {
  if (/Issue the parts/.test(await next(priya))) { const anil = await as("anil"); await issueAll(anil, jobUrl); await anil.context().close(); await reload(priya); } // parts first (UAT, 5 Dec)
  await until(priya, /Assign technicians/);
  await btn(priya, /^Assign technician/).click(); await dlg(priya).waitFor();
  await priya.keyboard.press("Escape"); await closed(priya);
  await btn(priya, /^Assign technician/).click(); const d = dlg(priya); await d.waitFor({ timeout: 5000 });
  await d.locator("label", { hasText: "Khalid" }).locator("input").first().check(); await d.locator("button", { hasText: /^Assign$/ }).click(); await settle(priya); await until(priya, /Start the work/);
  return "opened twice";
});

await step("NS-06", "A technician opening the job card is told what to do and where", async () => {
  const t = await as("khalid"); await t.goto(jobUrl);
  const b = await box(t); must(/Who does this/.test(b) && /Clock in on My jobs/.test(b), "technician box: " + b);
  await shot(t, "06-technician"); await t.context().close(); return `khalid: ${b.replace(/\s+/g, " ").slice(0, 200)}`;
});

await step("NS-07", "Extra work on a running job: quote it, then send it, then the answer (not 'waiting' too early)", async () => {
  await btn(priya, /^Start work$/).click(); await settle(priya); must(sql(`SELECT status FROM job_card WHERE id = '${jid()}'`) === "in_progress", "not started");
  await addLine(priya, "AC gas recharge"); await until(priya, /Quote the extra work/);
  await shot(priya, "07-quote-extra");
  await priya.click("#save-quote button:has-text('Save and quote the extra work')"); await settle(priya); await until(priya, /Send the extra work to the customer/);
  await btn(priya, /^(Send on WhatsApp|Prepare approval message)$/).click(); await priya.waitForURL(/msg=/); await reload(priya);
  must(/Wait for the customer's answer/.test(await next(priya)), "after sending: " + await next(priya));
  await priya.locator("a[href$='#record-answer']").first().click(); await dlg(priya).waitFor(); await answerAll(priya);
  // Since UAT 2 Dec approved extra work goes to the technician already on the job (lib/services/quotations.ts),
  // so it is on Khalid's My jobs without a separate Assign step.
  await reload(priya);
  const who = sql(`SELECT coalesce(u.full_name, '') FROM job_line l LEFT JOIN app_user u ON u.id = l.technician_id WHERE l.job_card_id = '${jid()}' AND l.extra_work AND l.line_type = 'labour' ORDER BY l.line_no DESC LIMIT 1`);
  if (!who) { await until(priya, /Assign the extra work/); await assign(priya, jobUrl, "Khalid"); await reload(priya); }
  must(!/Assign the extra work/.test(await next(priya)), "still asks to assign: " + await next(priya));
  return `extra work given to ${who || "Khalid (assigned)"}; next step: ${await next(priya)}`;
});

await step("NS-08", "Quality check fails: next step says what failed", async () => {
  // The work is finished first (UAT, 3 Dec): the branch user marks it complete when the technician cannot.
  for (let i = 0; i < 4 && await btn(priya, /^Mark work complete/).count(); i++) { await btn(priya, /^Mark work complete/).click(); await settle(priya); }
  await until(priya, /Send to quality check/); await btn(priya, /^Send to quality check$/).click(); await settle(priya); await until(priya, /Record the quality check/);
  const k = await as("yousef"); await k.goto(`${jobUrl}?t=${Date.now()}#qc-form`); const d = dlg(k); await d.waitFor();
  const sels = d.locator("select[name^='qc[']"); const n = await sels.count();
  for (let i = 0; i < n; i++) await sels.nth(i).selectOption(i === 0 ? "failed" : "done");
  await d.locator("input[name^='qcnote['], textarea[name^='qcnote[']").first().fill("Oil level low"); await d.locator("button:has-text('Record check')").click(); await k.waitForURL(/ok=|err=/); await k.context().close();
  await reload(priya); const b = await box(priya);
  must(/Fix what failed the quality check/.test(b) && /Oil level low/.test(b), "after fail: " + b);
  await shot(priya, "08-qc-failed"); return b.replace(/\s+/g, " ").slice(0, 200);
});

await step("NS-09", "Late job at quality check: the delay reason is chosen in the quality check form", async () => {
  for (let i = 0; i < 4 && await btn(priya, /^Mark work complete/).count(); i++) { await btn(priya, /^Mark work complete/).click(); await settle(priya); }
  // After a failed check the same box offers Send to quality check again once it is fixed.
  await until(priya, /Send to quality check|Fix what failed/); await btn(priya, /^Send to quality check/).click(); await settle(priya); await until(priya, /Record the quality check/);
  sql(`UPDATE job_card SET promised_at = now() - interval '1 hour', delay_reason = NULL WHERE id = '${jid()}'`);
  const k = await as("yousef"); await k.goto(jobUrl);
  must(/delay reason/i.test(await box(k)), "hint does not mention the delay reason: " + await box(k));
  await k.goto(`${jobUrl}?t=${Date.now()}#qc-form`); const d = dlg(k); await d.waitFor();
  const sels = d.locator("select[name^='qc[']"); const n = await sels.count();
  for (let i = 0; i < n; i++) await sels.nth(i).selectOption("done");
  await d.locator("select[name=delay_reason]").selectOption({ index: 1 }); await shot(k, "09-qc-late");
  await d.locator("button:has-text('Record check')").click(); await k.waitForURL(/ok=/); await k.context().close();
  await reload(priya); must(/Prepare the invoice/.test(await next(priya)), "after pass: " + await next(priya));
  return sql(`SELECT status || ' / ' || delay_reason FROM job_card WHERE id = '${jid()}'`);
});

await step("NS-10", "Cash customer after the invoice: take payment, and the car leaves once paid", async () => {
  await btn(priya, /Prepare the invoice/).click(); await priya.waitForURL(/\/invoice/); await settle(priya);
  await Promise.all([priya.waitForURL(/\/invoices\/[0-9a-f-]{36}/), priya.locator("button:has-text('Post invoice')").click()]); await priya.goto(jobUrl);
  const b = await box(priya) + " " + await priya.locator("main").innerText();
  must(/Take payment/.test(await next(priya)) && /on credit/i.test(b), "cash: " + (await box(priya)));
  return (await box(priya)).replace(/\s+/g, " ").slice(0, 200);
});

await step("NS-11", "Credit customer after the invoice: hand the car over now, invoice paid later", async () => {
  sql(`UPDATE customer SET payment_terms_days = 30, credit_limit = 100000 WHERE id = '${custId}'`);
  await reload(priya); const b = await box(priya);
  must(/Hand the car over/.test(await next(priya)) && /credit terms/.test(b), "credit: " + b);
  must(await priya.locator(".nextstep .steps .on").innerText().then((t) => /Handed over/.test(t)), "stage bar does not point at hand-over");
  await shot(priya, "11-credit-handover"); return b.replace(/\s+/g, " ").slice(0, 200);
});

await step("NS-12", "Credit customer's car handed over: next step is the payment, then the job closes when paid", async () => {
  const f = priya.locator("form", { has: priya.locator("button", { hasText: "Deliver the car" }) });
  for (const c of await f.locator("input[type=checkbox][name^=chk_]").all()) await c.check();
  await f.locator("select[name=old_parts]").selectOption("none").catch(() => f.locator("select[name=old_parts]").selectOption({ index: 1 }));
  const rb = f.locator("input[name=received_by_name]"); if (await rb.count()) await rb.fill("Walkin");
  const cv = f.locator("canvas").first(); if (await cv.count()) { await cv.scrollIntoViewIfNeeded(); const bb = await cv.boundingBox(); await priya.mouse.move(bb.x + 20, bb.y + 30); await priya.mouse.down(); await priya.mouse.move(bb.x + 150, bb.y + 50, { steps: 8 }); await priya.mouse.up(); }
  await f.locator("button:has-text('Deliver the car')").click(); await settle(priya); await until(priya, /Take payment/);
  const b = await box(priya); must(!/release it on credit|leaves once/.test(b), "still talks about letting the car go: " + b);
  return b.replace(/\s+/g, " ").slice(0, 200);
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
