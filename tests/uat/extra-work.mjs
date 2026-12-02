// "Extra work found" from start to finish (UAT, 2 Dec 2026: "extra work found, I'm unable to complete"). A technician
// reports extra work on My jobs; the advisor is told about it in Next step, adds it for the report (which closes
// the report), quotes it, records the customer's yes, is told to assign it, and the technician then sees it on
// My jobs. Needs the app on :3000, a fresh demo database and psql access to it. Run: node tests/uat/extra-work.mjs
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
const reload = async (p) => { await p.goto(p.url().split("?")[0].split("#")[0]); };
priya = await as("priya"); let jobUrl = "", docNo = "", t;
const jid = () => jobUrl.split("/").pop();

await step("EW-01", "Job in progress with one technician", async () => {
  const cust = sql("SELECT id FROM customer WHERE first_name = 'Fatima' LIMIT 1"), veh = sql("SELECT id FROM vehicle WHERE plate_number = '77120' LIMIT 1");
  const odo = Number(sql(`SELECT coalesce(max(odometer_in), 0) FROM job_card WHERE vehicle_id = '${veh}'`)) + 1000;
  await priya.goto(`${B}/enquiries/new?customer=${cust}&vehicle=${veh}`);
  await priya.fill("[name=service_asked]", "Service"); await priya.fill("input[name=follow_up_at]", "2026-12-25T10:00"); await priya.fill("input[name=odometer_in]", String(odo));
  await priya.click("button:has-text('Save enquiry')"); await priya.waitForURL(/\/enquiries\/[0-9a-f-]{36}/);
  let d = await pop(priya, "+ Add labour"); await d.locator("button:has-text('Add labour')").click(); await closed(priya); await until(priya, /Save the quotation/);
  await priya.click("#quote button:has-text('Save quotation')"); await until(priya, /Send the quotation/);
  await priya.locator(".nextstep a:has-text('Customer is here')").click(); d = open(priya).first(); await d.waitFor();
  await d.locator("button:has-text('Record answer')").click(); await closed(priya); await until(priya, /Create the job card/);
  d = await pop(priya, "Create job card"); await d.locator("button:has-text('Create job card')").click(); await priya.waitForURL(/\/jobs\//); jobUrl = priya.url().split("?")[0];
  await priya.locator(".nextstep a:has-text('Assign technicians')").click(); d = open(priya).first(); await d.waitFor();
  await d.locator("label", { hasText: "Arjun" }).locator("input").check(); await d.locator("button:has-text('Save technicians')").click(); await closed(priya); await until(priya, /Start the work/);
  await priya.locator(".nextstep button:has-text('Start work')").click(); await until(priya, /Send to quality check/);
  docNo = sql(`SELECT doc_no FROM job_card WHERE id = '${jid()}'`); return docNo;
});

await step("EW-02", "Technician reports extra work on My jobs", async () => {
  t = await as("arjun"); await t.goto(B + "/my-jobs");
  await t.locator(".techjob", { hasText: docNo }).first().locator("button[data-popup]", { hasText: "Found extra work" }).click(); const d = open(t).first(); await d.waitFor();
  await d.locator("input[name=description]").fill("Front brake discs worn"); await d.locator("button:has-text('Send to the advisor')").click(); await t.waitForURL(/ok=/);
  return sql(`SELECT status FROM extra_work_report WHERE job_card_id = '${jid()}'`);
});

await step("EW-03", "Advisor: Next step says to quote what the technician found (not 'Send to quality check')", async () => {
  await reload(priya); await until(priya, /Quote the extra work the technician found/);
  must(/Front brake discs worn/.test(await box(priya)), "report not named: " + await box(priya));
  await shot(priya, "EW-03-report"); return (await box(priya)).replace(/\s+/g, " ");
});

await step("EW-04", "Adding labour for it closes the report as quoted", async () => {
  await priya.locator(".nextstep a:has-text('Add labour for it')").click(); const d = open(priya).first(); await d.waitFor();
  must(await d.locator("select[name=report_id]").inputValue() !== "", "report not chosen by default");
  await d.locator("select[name=service_id]").selectOption({ label: /AC gas recharge/ }).catch(() => d.locator("select[name=service_id]").selectOption({ index: 2 }));
  await d.locator("button:has-text('Add labour')").click(); await closed(priya); await until(priya, /Quote the extra work$/);
  const s = sql(`SELECT status || ' / ' || handled_note FROM extra_work_report WHERE job_card_id = '${jid()}'`);
  must(s.startsWith("quoted / Added under Job lines"), "report " + s); return s;
});

await step("EW-05", "Customer says yes: Next step says to assign the extra work", async () => {
  await priya.click("#quote button:has-text('Save new revision')"); await until(priya, /Send the extra work/);
  await priya.locator(".nextstep a:has-text('Customer is here')").click(); const d = open(priya).first(); await d.waitFor();
  await d.locator("button:has-text('Record answer')").click(); await closed(priya); await until(priya, /Assign the extra work/);
  await shot(priya, "EW-05-assign"); return (await box(priya)).replace(/\s+/g, " ");
});

await step("EW-06", "Assigned: the technician sees it on My jobs, and the job can go to quality check", async () => {
  await priya.locator(".nextstep a:has-text('Assign technicians')").click(); const d = open(priya).first(); await d.waitFor();
  await d.locator("label", { hasText: "Arjun" }).locator("input").check(); await d.locator("button:has-text('Save technicians')").click(); await closed(priya); await until(priya, /Send to quality check/);
  await t.goto(B + "/my-jobs"); const n = await t.locator(".techjob", { hasText: docNo }).count();
  must(n === 2, `technician sees ${n} tiles for ${docNo}`); return `${n} tiles on My jobs`;
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
