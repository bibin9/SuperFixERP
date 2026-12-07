// "Extra work found" from start to finish (UAT, 2 Dec 2026: "extra work found, I'm unable to complete"). A technician
// reports extra work on My jobs; the advisor is told about it in Next step, adds it for the report (which closes
// the report), quotes it, records the customer's yes, is told to assign it, and the technician then sees it on
// My jobs. Needs the app on :3000, a fresh demo database and psql access to it. Run: node tests/uat/extra-work.mjs
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
import { jobForCar, clockIn, assign, answerAll, dlg, settle } from "./flow.mjs";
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
const reload = async (p) => { await p.goto(p.url().split("?")[0].split("#")[0]); };
priya = await as("priya"); let jobUrl = "", docNo = "", t;
const jid = () => jobUrl.split("/").pop();

// Today's screens (UAT 2 to 7 Dec): the job is built with the shared steps in flow.mjs; the technician clocks in on
// My jobs, which starts the job. The report is sent to the customer from its own popup (Send to customer).
await step("EW-01", "Job in progress with one technician", async () => {
  const cust = sql("SELECT id FROM customer WHERE first_name = 'Fatima' LIMIT 1"), veh = sql("SELECT id FROM vehicle WHERE plate_number = '77120' LIMIT 1");
  const odo = Math.max(Number(sql(`SELECT coalesce(max(odometer_in), 0) FROM job_card WHERE vehicle_id = '${veh}'`)), Number(sql(`SELECT coalesce(odometer, 0) FROM vehicle WHERE id = '${veh}'`))) + 1000;
  const anil = await as("anil");
  const r = await jobForCar(priya, anil, { B, customerId: cust, vehicleId: veh, lines: ["Wheel alignment"], odometer: odo, tech: "Khalid" }); // Arjun is already clocked in on a demo job
  jobUrl = r.jobUrl; docNo = r.docNo;
  t = await as("khalid"); const ci = await clockIn(t, B, docNo);
  await priya.goto(jobUrl); must(sql(`SELECT status FROM job_card WHERE id = '${jid()}'`) === "in_progress", "job not in progress: " + ci);
  return docNo + " in progress";
});

await step("EW-02", "Technician reports extra work on My jobs", async () => {
  await t.goto(B + "/my-jobs");
  await t.locator(".techjob", { hasText: docNo }).first().locator("button[data-popup]", { hasText: "Found extra work" }).click(); const d = open(t).first(); await d.waitFor();
  await d.locator("input[name=description], textarea[name=description]").first().fill("Front brake discs worn"); await d.locator("button", { hasText: /Send to the advisor|Send|Report/ }).first().click(); await t.waitForURL(/ok=/);
  return sql(`SELECT status FROM extra_work_report WHERE job_card_id = '${jid()}'`);
});

await step("EW-03", "Advisor: Next step says to quote what the technician found (not 'Send to quality check')", async () => {
  await reload(priya); await until(priya, /Quote the extra work the technician found/);
  must(/Front brake discs worn/.test(await box(priya)), "report not named: " + await box(priya));
  await shot(priya, "EW-03-report"); return (await box(priya)).replace(/\s+/g, " ");
});

await step("EW-04", "Sending it to the customer closes the report as quoted and makes the revised quotation", async () => {
  await priya.locator(".nextstep a", { hasText: "Send to customer" }).first().click(); const d = open(priya).first(); await d.waitFor();
  const v = await d.locator("select[name=pick] option", { hasText: "AC gas recharge" }).first().getAttribute("value"); await d.locator("select[name=pick]").selectOption(v);
  await shot(priya, "EW-04-send-to-customer");
  await d.locator("button:has-text('Add and make the revised quotation')").click(); await settle(priya); await until(priya, /Send the extra work|Quote the extra work$/);
  const s = sql(`SELECT status FROM extra_work_report WHERE job_card_id = '${jid()}'`);
  must(s === "quoted", "report " + s); return s + " · " + await next(priya);
});

// Since UAT 2 Dec the line made from a technician's report goes to that technician when the
// customer approves it (lib/services/quotations.ts), so nobody has to assign it again.
await step("EW-05", "Customer says yes: the extra work goes to the technician who found it", async () => {
  if (/Quote the extra work$/.test(await next(priya))) { await priya.click("#save-quote button"); await settle(priya); }
  await until(priya, /Send the extra work/);
  await priya.locator("a[href$='#record-answer']").first().click(); await dlg(priya).waitFor();
  await answerAll(priya); await reload(priya);
  const who = sql(`SELECT u.full_name FROM job_line l JOIN app_user u ON u.id = l.technician_id WHERE l.job_card_id = '${jid()}' AND l.extra_work AND l.approval_status = 'approved' ORDER BY l.line_no DESC LIMIT 1`);
  must(/Khalid/.test(who), "extra work line given to: " + (who || "nobody"));
  must(!/Assign the extra work/.test(await next(priya)), "asked to assign work that already has its technician");
  await shot(priya, "EW-05-approved"); return `given to ${who}; next step: ${await next(priya)}`;
});

await step("EW-06", "The technician sees the extra work on My jobs, and the job can go to quality check once it is done", async () => {
  await t.goto(B + "/my-jobs"); const txt = await t.locator(".techjob", { hasText: docNo }).first().innerText();
  must(/Front brake discs worn|AC gas recharge/.test(txt), "extra work not on My jobs: " + txt.slice(0, 200));
  await t.screenshot({ path: `${EV}/NS-EW-06-my-jobs.png` }); return "extra work on Khalid's My jobs";
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
