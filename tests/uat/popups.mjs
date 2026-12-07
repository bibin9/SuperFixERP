// Sub-tasks in popups and "+ New" from the pickers (20 Nov 2026): a popup saves and the page behind refreshes,
// a refused save opens the popup again with the reason and what was typed, "+ New" adds a customer, car or
// part without leaving the form and selects it. Needs the app on :3000 and a fresh demo database.
// Run: node tests/uat/popups.mjs
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
const { chromium } = require("playwright");
const B = "http://localhost:3000", PW = "Superfix@2026", EV = process.env.EVIDENCE_DIR || "uat-evidence"; fs.mkdirSync(EV, { recursive: true });
const browser = await chromium.launch();
async function as(user, viewport = { width: 1366, height: 900 }) {
  const c = await browser.newContext({ viewport }); const p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL(`${B}/`), p.click("button:has-text('Sign in')")]); return p;
}
const open = (p) => p.locator("dialog[open]");
const pop = async (p, label) => { await p.locator("button[data-popup], button[data-quickadd]", { hasText: label }).first().click(); await open(p).first().waitFor(); return open(p).first(); };
const closed = (p) => open(p).first().waitFor({ state: "detached", timeout: 15000 });
const next = (p) => p.locator(".nextstep h2").first().innerText();
let pass = 0, fail = 0;
const step = async (id, name, fn) => {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ?? ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message).split("\n")[0]); }
};
const must = (c, m) => { if (!c) throw new Error(m); };
const uniq = String(Date.now()).slice(-7);
// A valid Emirates ID (the form checks the last digit since the field validations of 30 Nov).
const eid = (() => { const b = "7841990" + uniq; let sum = 0; for (let i = 0; i < b.length; i++) { let d = Number(b[b.length - 1 - i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; } return b + ((10 - (sum % 10)) % 10); })();

const yousef = await as("yousef"); let enqUrl = "", jobUrl = "";

await step("TC-POP-01", "+ New customer from a new enquiry opens the enquiry for that customer", async () => {
  await yousef.goto(B + "/enquiries/new"); const d = await pop(yousef, "+ New customer");
  await d.locator("select[name=title]").selectOption({ index: 1 }); await d.locator("input[name=first_name]").fill("Popup"); await d.locator("input[name=last_name]").fill("Tester");
  await d.locator("input[name=mobile]").fill("050" + uniq); await d.locator("select[name=id_type]").selectOption({ index: 1 }); await d.locator("input[name=id_number]").fill(eid);
  await yousef.screenshot({ path: `${EV}/POP-01-new-customer.png` });
  await d.locator("button:has-text('Save and use it')").click(); await yousef.waitForURL(/customer=/);
  return yousef.url();
});
// Make and model are lists (UAT, 2 Dec); the enquiry asks for the customer's complaints from a list.
await step("TC-POP-02", "+ New car is added and selected; a missing VIN is refused inside the popup", async () => {
  const d = await pop(yousef, "+ New car");
  must(await d.locator("select[name=plate_code]").count() === 1, "plate code is not a list");
  await d.locator("select[name=plate_code]").selectOption({ index: 1 }); await d.locator("input[name=plate_number]").fill(uniq.slice(-5));
  await d.locator("select[name=make]").selectOption("Toyota"); await d.locator("select[name=model]").selectOption("Camry"); await d.locator("input[name=model_year]").fill("2021");
  await d.locator("button:has-text('Save and use it')").click();
  must(/VIN/.test(await d.locator(".flash.err").innerText()), "missing VIN not refused");
  await d.locator("input[name=vin_missing_reason]").fill("Not on the registration card"); await d.locator("button:has-text('Save and use it')").click(); await closed(yousef);
  const sel = await yousef.locator("select[name=vehicle_id]").evaluate((s) => s.options[s.selectedIndex].text); must(/Camry/.test(sel), "car not selected: " + sel);
  await yousef.selectOption("select[aria-label='Choose a complaint']", { label: "Periodic service due" }); await yousef.fill("input[name=follow_up_at]", "2026-11-25T10:00");
  if (await yousef.locator("select[name=source] option").count() > 1) await yousef.selectOption("select[name=source]", { index: 1 });
  await yousef.click("button:has-text('Save enquiry')"); await yousef.waitForURL(/\/enquiries\/[0-9a-f-]{36}/); enqUrl = yousef.url().split("?")[0];
  return sel;
});
// Lines are added in the table on the quotation page since 3 Dec (no Add labour popup); the customer's answer is
// recorded in a popup, and a refused answer opens that popup again with the reason and what was chosen.
let quoteUrl = "";
// Every line needs an answer (UAT, 3 Dec): Approve all when there are several.
const allYes = async (d) => { const b = d.locator("[data-testid=bulk-answer] button", { hasText: "Approve all" }); if (await b.count()) await b.click(); else for (const r of await d.locator("input[type=radio][value=approved]").all()) await r.check(); };
// On the quotation page the answer popup opens from the next-step link (#record-answer), not a button of its own.
const answer = async (p) => { await p.locator("a[href$='#record-answer']").first().click(); await open(p).first().waitFor(); return open(p).first(); };
await step("TC-POP-03", "Quotation: work added in the table, saved; Record the customer's answer opens as a popup", async () => {
  await Promise.all([yousef.waitForURL(/\/quotations\/[0-9a-f-]{36}/), yousef.click("button:has-text('Create quotation')")]); quoteUrl = yousef.url().split("?")[0];
  const v = await yousef.locator("select[name=pick] option", { hasText: "Wheel alignment" }).first().getAttribute("value");
  await yousef.locator("select[name=pick]").selectOption(v); await yousef.locator("#new-line select[name=for_request]").selectOption("Periodic service due");
  await yousef.locator("#new-line-form").evaluate((f) => f.requestSubmit()); await yousef.waitForLoadState("networkidle"); await yousef.waitForTimeout(500);
  await yousef.click("#save-quote button:has-text('Save quotation')"); await yousef.waitForLoadState("networkidle");
  const d = await answer(yousef); await yousef.screenshot({ path: `${EV}/POP-03-record-answer.png` });
  must(await d.locator("button:has-text('Record answer')").count(), "no Record answer in the popup"); await d.locator("button.popup-x").click();
  return (await yousef.locator("#lines tbody tr:not(#new-line)").count()) + " line(s); popup opens and closes";
});
await step("TC-POP-06", "A refused save opens the popup again with the reason and the typed values", async () => {
  let d = await answer(yousef); await allYes(d);
  await d.locator("select[name=channel]").selectOption("whatsapp_reply"); await d.locator("button:has-text('Record answer')").click();
  await yousef.waitForTimeout(1500); d = open(yousef).first(); await d.waitFor();
  const e = await d.locator(".flash.err").innerText(); must(/note/i.test(e), e);
  await yousef.screenshot({ path: `${EV}/POP-06-refused.png` });
  return e;
});
await step("TC-POP-04", "Record the customer's answer in the popup: the draft job card opens", async () => {
  let d = open(yousef).first(); if (!await d.count()) d = await answer(yousef);
  await allYes(d); await d.locator("select[name=channel]").selectOption("in_person");
  await d.locator("button:has-text('Record answer')").click(); await yousef.waitForURL(/\/jobs\/[0-9a-f-]{36}/); jobUrl = yousef.url().split("?")[0];
  await yousef.fill("#checkin-form input[name=odometer_in]", "45000"); await yousef.click("button:has-text('Save job card')"); await yousef.waitForLoadState("networkidle"); await yousef.waitForTimeout(600);
  return await next(yousef);
});
await step("TC-POP-05", "Next step Assign technicians opens the popup; saving moves the job on", async () => {
  // Parts are issued by the store before technicians are assigned (UAT, 5 Dec).
  const anil = await as("anil");
  for (let i = 0; i < 10; i++) { await anil.goto(`${jobUrl}?t=${Date.now()}#job-parts`); await anil.waitForTimeout(700); const btn = open(anil).locator("button", { hasText: "Issue to the job" }).first(); if (!await btn.count()) break; await btn.click(); await anil.waitForLoadState("networkidle"); await anil.waitForTimeout(600); }
  await yousef.goto(jobUrl); must(/Assign technicians/.test(await next(yousef)), "next step " + await next(yousef));
  await yousef.locator(".nextstep a, .nextstep button", { hasText: /Assign technicians/ }).first().click(); const d = open(yousef).first(); await d.waitFor();
  await d.locator("label", { hasText: "Ramesh" }).locator("input").first().check(); await yousef.screenshot({ path: `${EV}/POP-05-assign.png` });
  await d.locator("button", { hasText: /^Assign$/ }).click(); await closed(yousef);
  must(/Start the work/.test(await next(yousef)), "next step " + await next(yousef)); return await next(yousef);
});
await step("TC-POP-07", "Saving twice in a row (same message back) still closes the popup", async () => {
  for (const k of [1, 2]) {
    await yousef.goto(jobUrl); const d = await pop(yousef, "Change the promised time");
    await d.locator("input[type=datetime-local]").first().fill(`2026-12-2${k}T1${k}:00`);
    await d.locator("select[name=delay_reason]").selectOption({ index: 1 });
    await d.locator("button", { hasText: /Send new time|^Save/ }).first().click(); await closed(yousef);
  }
  return "Promised time changed twice; the popup closed both times";
});
await step("TC-POP-08", "A link to /jobs/<id>#newtime opens the promised-time popup", async () => {
  await yousef.goto(jobUrl + "#newtime"); const d = open(yousef).first(); await d.waitFor();
  return await d.getAttribute("aria-label");
});
// + New part is in the job lines' empty row since 3 Dec (no Add part popup); it opens the New part popup on top.
await step("TC-POP-09", "+ New part from the job lines (popup over the page) for the administrator", async () => {
  const admin = await as("admin"); await admin.goto(jobUrl); await admin.locator("#new-line button[data-quickadd=items], button[data-quickadd=items]").first().click();
  const d2 = admin.locator("dialog[open][aria-label='New part']"); await d2.waitFor();
  await d2.locator("input[name=part_no]").fill("PX-" + uniq); await d2.locator("input[name=description]").fill("Popup test filter");
  const cat = d2.locator("select[name=category]"); if (await cat.count()) await cat.selectOption({ index: 1 }); await d2.locator("input[name=list_price]").fill("45");
  await admin.screenshot({ path: `${EV}/POP-09-new-part.png` });
  await d2.locator("button:has-text('Save and use it')").click(); await d2.waitFor({ state: "detached" });
  const sel = await admin.locator("select[name=pick]").evaluate((s) => s.options[s.selectedIndex].text); must(sel.includes("PX-" + uniq), sel);
  return sel;
});
await step("TC-POP-10", "Popups fit a phone screen", async () => {
  const p = await as("yousef", { width: 390, height: 844 }); await p.goto(jobUrl); const d = await pop(p, "Change the promised time");
  const box = await d.boundingBox(); must(box.width <= 390 && box.x >= 0, JSON.stringify(box)); await p.screenshot({ path: `${EV}/POP-10-phone.png` });
  return JSON.stringify(box);
});
// Since UAT 2 Dec the branch user may add a part from the picker; a technician may not (tests/quick-add.test.ts).
await step("TC-POP-11", "Technician gets no + New part button; the branch user has it", async () => {
  const t = await as("ramesh"); await t.goto(jobUrl); await t.screenshot({ path: `${EV}/POP-11-technician.png` });
  must(/Job card/.test(await t.locator("h1").innerText()), "assigned technician cannot open the job card");
  must(await t.locator("button[data-quickadd=items]").count() === 0, "+ New part shown to a technician");
  await yousef.goto(jobUrl); must(await yousef.locator("button[data-quickadd=items]").count() > 0, "branch user has no + New part");
  return "technician: hidden; branch user: shown";
});
console.log(`\n${pass} passed, ${fail} failed`); await browser.close(); process.exit(fail ? 1 : 0);
