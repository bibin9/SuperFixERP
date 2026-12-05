// Client, 5 Dec (project rule): the whole job flow end to end in the browser, as each role, with a screenshot of
// every step and a check that each action button shows only when it is the valid next step.
// Enquiry → quotation → job card → parts (in stock, from another branch, ordered stock part, non-stock part)
// → transfer and purchase order → receive → supplier bill → issue → assign technician → work → QC → invoice → payment.
// Roles (UAT has four: Admin, Branch user, Procurement, Technician):
//   Service advisor = priya (Branch user, YAS) · Branch manager = yousef (Branch user, YAS) · Store keeper = anil
//   (Procurement, head office: receives, prices, issues, approves transfers) · Technician = ramesh · Admin = admin.
//   omar (Branch user, QUS) dispatches the transfer from QUS.
// Test data: three parts added to the item list by SQL (one only at QUS, one nowhere, one non-stock); the rest is
// done on the screens. Needs the app (B, default :3000) and a fresh demo database (PG_URL).
// Run: node tests/uat/job-flow-roles.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/job-flow";
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
fs.mkdirSync(EV, { recursive: true });
const browser = await chromium.launch();
const pages = {};
async function as(user) {
  if (pages[user]) return pages[user];
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 } }); const p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]);
  return (pages[user] = p);
}
let n = 0, pass = 0, fail = 0;
const shot = async (p, name, full = false) => { n++; const f = `${EV}/${String(n).padStart(2, "0")}-${name}.png`; await p.screenshot({ path: f, fullPage: full }); return f; };
async function step(id, name, fn) {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).slice(0, 160)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [u, p] of Object.entries(pages)) await p.screenshot({ path: `${EV}/FAIL-${id}-${u}.png` }).catch(() => {}); }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const flash = async (p) => (await p.locator(".flash").first().innerText().catch(() => "")).trim();
const nextStep = async (p) => (await p.locator(".nextstep").first().innerText().catch(() => "")).replace(/\s+/g, " ");
const dlg = (p) => p.locator("dialog[open]");
const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(600); };
const btns = async (p, scope = "main") => (await p.locator(`${scope} button:visible, ${scope} a.btn:visible`).allInnerTexts()).map((t) => t.trim()).filter(Boolean);
const has = (list, re) => list.some((t) => re.test(t));

// Test data: three parts.
sql(`INSERT INTO item (part_no, description, list_price, vat_code, item_type, category, preferred_supplier_id)
  SELECT x.p, x.d, x.lp, 'SR', x.t, 'parts', (SELECT id FROM supplier WHERE active ORDER BY name_en LIMIT 1)
    FROM (VALUES ('E2E-TRF','Brake disc (from another branch)',300,'stock'),('E2E-PO','Wiper motor (to order)',220,'stock'),('E2E-NS','1234 toy (non-stock)',90,'non_stock')) x(p,d,lp,t)
   WHERE NOT EXISTS (SELECT 1 FROM item WHERE part_no = x.p)`);
sql(`INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) SELECT i.id, b.id, 3, 150 FROM item i, branch b WHERE i.part_no = 'E2E-TRF' AND b.code = 'QUS' ON CONFLICT DO NOTHING`);

let jobNo = "", jobUrl = "", quoteUrl = "", trNo = "", poNo = "", poUrl = "";
// A fresh load each time (a change of the #hash alone would not reload the page or open the popup).
const openHash = async (p, hash) => { await p.goto(`${jobUrl}?t=${Date.now()}#${hash}`); await p.waitForTimeout(700); return dlg(p); };
const openParts = (p) => openHash(p, "job-parts");
const partRow = (p, code) => dlg(p).locator("tbody > tr").filter({ has: p.locator("td:nth-child(2)", { hasText: code }) });

await step("E2E-01", "Service advisor: enquiry for a customer's car, the concern and the car's check-in details", async () => {
  const p = await as("priya");
  await p.goto(B + "/enquiries/new");
  await Promise.all([p.waitForURL(/customer=/), p.locator("main tr", { hasText: "Rajesh Pillai" }).locator("a").click()]);
  await p.locator("select[name=vehicle_id]").selectOption({ index: 1 });
  await p.locator("main select").nth(1).selectOption({ label: "Periodic service due" });
  await p.locator("summary", { hasText: "The car is here" }).click(); await p.fill("input[name=odometer_in]", "200000"); await p.fill("input[name=fuel_level]", "4");
  await shot(p, "advisor-new-enquiry", true);
  await Promise.all([p.waitForURL(/\/enquiries\/[0-9a-f-]{36}/), p.click("button:has-text('Save enquiry')")]); await settle(p);
  must(/Create the quotation/.test(await nextStep(p)), "next step: " + await nextStep(p));
  await shot(p, "advisor-enquiry-saved");
  return await flash(p);
});

await step("E2E-02", "Service advisor: quotation with the service, an in-stock part, a part only at QUS, a part to order and a non-stock part", async () => {
  const p = await as("priya");
  await Promise.all([p.waitForURL(/\/quotations\//), p.click("button:has-text('Create quotation')")]); await settle(p);
  quoteUrl = p.url().split("?")[0];
  for (const code of ["E2E-TRF", "E2E-PO", "E2E-NS"]) {
    const v = await p.locator("select[name=pick] option", { hasText: code }).first().getAttribute("value");
    await p.locator("select[name=pick]").selectOption(v); await p.locator("#new-line input[name=qty]").fill("1");
    await p.locator("#new-line-form").evaluate((f) => f.requestSubmit()); await settle(p);
    must(/Line added/.test(await flash(p)), `adding ${code}: ${await flash(p)}`);
  }
  must(!has(await btns(p), /Send on WhatsApp|record answer/i), "send or record answer shown before the quotation is saved");
  await p.click("#save-quote button:has-text('Save quotation')"); await settle(p);
  must(/Send the quotation/.test(await nextStep(p)), "next step: " + await nextStep(p));
  const b = await btns(p); must(has(b, /Send on WhatsApp/) && has(b, /Customer is here: record answer/), "send / record answer missing after save");
  await shot(p, "advisor-quotation-saved", true);
  return await flash(p);
});

await step("E2E-03", "Service advisor: the customer at the counter approves every line; the job card is created as a draft", async () => {
  const p = await as("priya");
  await p.click("a:has-text('Customer is here: record answer')"); const d = dlg(p); await d.locator("input[value=approved]").first().waitFor();
  for (const r of await d.locator("input[value=approved]").all()) await r.check();
  await d.locator("select[name=channel]").selectOption({ label: "In person" });
  await shot(p, "advisor-customer-answer");
  await Promise.all([p.waitForURL(/\/jobs\/[0-9a-f-]{36}/), d.locator("button:has-text('Record answer')").click()]); await settle(p);
  jobUrl = p.url().split("?")[0].split("#")[0]; jobNo = (await p.locator("h1").innerText()).replace("Job card ", "").trim();
  must(/complete the job card when the car arrives/i.test(await nextStep(p)), "next step: " + await nextStep(p));
  must(!has(await btns(p), /Assign technician/), "Assign technicians shown on a draft job card");
  await shot(p, "advisor-job-card-draft");
  return await flash(p);
});

await step("E2E-04", "Service advisor: check-in with the customer's signature; the next step is to get the missing parts", async () => {
  const p = await as("priya");
  const cv = p.locator("#checkin-form canvas"); await cv.scrollIntoViewIfNeeded(); const bb = await cv.boundingBox();
  await p.mouse.move(bb.x + 20, bb.y + 30); await p.mouse.down(); await p.mouse.move(bb.x + 120, bb.y + 60, { steps: 8 }); await p.mouse.move(bb.x + 200, bb.y + 25, { steps: 8 }); await p.mouse.up();
  await shot(p, "advisor-checkin-signed");
  await p.click("button:has-text('Save job card')"); await settle(p);
  must(/checked in/.test(await flash(p)), "flash: " + await flash(p));
  must(/Get the parts that are not in stock/.test(await nextStep(p)), "next step: " + await nextStep(p));
  await shot(p, "advisor-job-card-checked-in");
  return await nextStep(p);
});

await step("E2E-05", "Parts panel, each part's next step: issue (in stock), transfer from QUS, order (no branch has it), order (non-stock)", async () => {
  const p = await as("yousef");
  const d = await openParts(p);
  must(/Parts: 6 to do/.test(await p.locator("button[data-popup=job-parts]").innerText()), "chip: " + await p.locator("button[data-popup=job-parts]").innerText());
  must(/In stock: issue 1/.test(await partRow(p, "FLT-OIL-90915").innerText()), "in-stock line");
  must(/QUS has 3/.test(await partRow(p, "E2E-TRF").innerText()) && await partRow(p, "E2E-TRF").locator("button", { hasText: "Transfer from QUS" }).isVisible(), "transfer offer");
  must(/order it/.test(await partRow(p, "E2E-PO").innerText()), "order line");
  must(/Not a stock part: order it/.test(await partRow(p, "E2E-NS").innerText()), "non-stock line");
  must(await d.locator("a", { hasText: "+ Raise purchase order" }).isVisible(), "Raise purchase order missing while parts need ordering");
  await shot(p, "manager-parts-panel-start");
  return "6 to do";
});

await step("E2E-06", "Technician: cannot open a job card they are not assigned to yet", async () => {
  const p = await as("ramesh");
  await p.goto(jobUrl); await settle(p);
  must(/could not be shown/.test(await p.locator("main").first().innerText()), "the technician opened a job they are not on");
  await shot(p, "technician-not-assigned-yet");
  return "not shown";
});

await step("E2E-07", "Branch manager: asks QUS for the brake disc (transfer) from the parts panel", async () => {
  const p = await as("yousef");
  await openParts(p);
  await partRow(p, "E2E-TRF").locator("button", { hasText: "Transfer from QUS" }).click(); await settle(p);
  const f = await flash(p); must(/Transfer YAS-TR-/.test(f), "flash: " + f); trNo = f.match(/YAS-TR-\d+-\d+/)[0];
  await openParts(p);
  must(/Coming from another branch on transfer/.test(await partRow(p, "E2E-TRF").innerText()), "line after the request: " + await partRow(p, "E2E-TRF").innerText());
  must(!await partRow(p, "E2E-TRF").locator("button", { hasText: "Transfer from QUS" }).isVisible(), "transfer button still offered");
  await shot(p, "manager-transfer-requested");
  return trNo;
});

await step("E2E-08", "Branch manager: orders the wiper motor and the non-stock part on one purchase order from the job card", async () => {
  const p = await as("yousef");
  const d = await openHash(p, "raise-po");
  const row = (code) => d.locator("tbody tr").filter({ hasText: code }).last();
  must(/coming on transfer/.test(await row("E2E-TRF").innerText()), "the transfer part is not marked as coming on transfer");
  for (const code of ["E2E-PO", "E2E-NS"]) await row(code).locator("input[type=checkbox]").check();
  await shot(p, "manager-raise-po");
  await d.locator("button", { hasText: "Place the order" }).click(); await settle(p);
  const f = await flash(p); must(/YAS-PO-/.test(f), "flash: " + f); poNo = f.match(/YAS-PO-\d+-\d+/)[0];
  await p.goto(jobUrl); await settle(p);
  must(!has(await btns(p), /Raise purchase order/), "Raise purchase order still shown after everything is ordered");
  await shot(p, "manager-po-raised-on-lines");
  return f;
});

await step("E2E-09", "Store keeper (Procurement): approves the transfer in Approvals", async () => {
  const p = await as("anil");
  await p.goto(B + "/approvals");
  const row = p.locator("main div", { hasText: trNo }).filter({ has: p.locator("button:has-text('Approve')") }).last();
  await shot(p, "storekeeper-approvals-inbox");
  await row.locator("button:has-text('Approve')").click(); await settle(p);
  must(/Approved/.test(await flash(p)), "flash: " + await flash(p));
  return await flash(p);
});

await step("E2E-10", "QUS branch user: dispatches the brake disc to Yas", async () => {
  const p = await as("omar");
  await p.goto(B + "/stock/transfers"); await p.locator("main a", { hasText: trNo }).first().click(); await settle(p);
  must(await p.locator("button", { hasText: "Dispatch (fulfil)" }).isVisible(), "no Dispatch button on an approved transfer");
  await p.locator("button", { hasText: "Dispatch (fulfil)" }).click(); await settle(p);
  must(/Dispatched/.test(await p.locator("main").first().innerText()), "not dispatched: " + await flash(p));
  must(!await p.locator("button", { hasText: "Dispatch (fulfil)" }).isVisible(), "Dispatch still offered after dispatch");
  await shot(p, "qus-transfer-dispatched");
  return await flash(p);
});

await step("E2E-11", "Branch manager cannot see costs, so the draft order waits for Procurement; the store keeper puts in the prices and places it", async () => {
  const y = await as("yousef"); await openParts(y);
  must(/Procurement puts in the price/.test(await partRow(y, "E2E-PO").innerText()), "branch manager line: " + await partRow(y, "E2E-PO").innerText());
  must(!await partRow(y, "E2E-PO").locator("button", { hasText: "Place the order" }).isVisible(), "branch manager can place without a price");
  await shot(y, "manager-po-draft-waits-for-procurement");
  const p = await as("anil");
  await openParts(p);
  // One order holds both lines: it is placed once, from its first line, with a price for each line.
  must(/Placed together with line/.test(await partRow(p, "E2E-NS").innerText()) && !await partRow(p, "E2E-NS").locator("button").count(), "second line of the same order: " + await partRow(p, "E2E-NS").innerText());
  const prices = partRow(p, "E2E-PO").locator("input[name$='.unit_price']");
  must(await prices.count() === 2, "expected a price for both lines of the order, got " + await prices.count());
  await prices.nth(0).fill("120"); await prices.nth(1).fill("40");
  await shot(p, "storekeeper-place-order");
  await partRow(p, "E2E-PO").locator("button", { hasText: "Place the order" }).click(); await settle(p);
  must(sql(`SELECT string_agg(unit_price::numeric(10,2)::text, ',' ORDER BY line_no) FROM po_line pl JOIN purchase_order p ON p.id = pl.po_id WHERE p.doc_no = '${poNo}'`) === "120.00,40.00", "order prices not saved");
  await openParts(p);
  must(/Ordered on/.test(await partRow(p, "E2E-PO").innerText()) && /Ordered on/.test(await partRow(p, "E2E-NS").innerText()), "not placed: " + await partRow(p, "E2E-PO").innerText());
  await shot(p, "storekeeper-order-placed");
  return await flash(p);
});

await step("E2E-12", "Store keeper: the transfer arrives; received on the job card, the brake disc is ready to issue", async () => {
  const p = await as("anil"); await openParts(p);
  const r = partRow(p, "E2E-TRF");
  must(await r.locator("button", { hasText: "Part arrived: receive it" }).isVisible(), "no receive button for the dispatched transfer: " + await r.innerText());
  await r.locator("button", { hasText: "Part arrived: receive it" }).click(); await settle(p);
  await openParts(p);
  must(/In stock: issue 1/.test(await partRow(p, "E2E-TRF").innerText()), "after receipt: " + await partRow(p, "E2E-TRF").innerText());
  await shot(p, "storekeeper-transfer-received");
  return await flash(p);
});

await step("E2E-13", "Store keeper: the supplier delivers; the wiper motor goes into stock for the job, the non-stock part goes straight onto the job", async () => {
  const p = await as("anil");
  for (const code of ["E2E-PO", "E2E-NS"]) {
    await openParts(p); const r = partRow(p, code);
    must(await r.locator("button", { hasText: /^Receive$/ }).isVisible(), `no Receive button on ${code}: ` + await r.innerText());
    if (code === "E2E-PO") await shot(p, "storekeeper-receive");
    await r.locator("button", { hasText: /^Receive$/ }).click(); await settle(p);
  }
  await openParts(p);
  must(/In stock: issue 1/.test(await partRow(p, "E2E-PO").innerText()), "wiper motor: " + await partRow(p, "E2E-PO").innerText());
  must(/Done: received for the job/.test(await partRow(p, "E2E-NS").innerText()) && /1 of 1/.test(await partRow(p, "E2E-NS").innerText()), "non-stock part: " + await partRow(p, "E2E-NS").innerText());
  must(!await partRow(p, "E2E-NS").locator("button").count(), "buttons left on the non-stock part");
  await shot(p, "storekeeper-received");
  const pills = await p.locator("main").first().innerText();
  poUrl = B + "/purchasing/" + sql(`SELECT id FROM purchase_order WHERE doc_no = '${poNo}'`);
  return /Received/.test(pills) ? "PO shows Received on the job card" : "";
});

await step("E2E-14", "Store keeper: enters the supplier's bill from the order; the order shows Billed and stops asking for the bill", async () => {
  const p = await as("anil");
  await p.goto(poUrl); await settle(p);
  must(/Pending billing/.test(await p.locator("main").first().innerText()), "order stage is not Pending billing");
  must(await p.locator("a", { hasText: "Enter the supplier's bill" }).isVisible(), "no Enter the supplier's bill button on a received, unbilled order");
  await shot(p, "storekeeper-po-pending-billing");
  await p.locator("a", { hasText: "Enter the supplier's bill" }).click(); await settle(p);
  await p.fill("input[name=supplier_invoice_no]", "AGMC-" + Date.now().toString().slice(-6));
  must(await p.locator("input[name^='bq[']").count() === 2, "both received lines should be filled in");
  await shot(p, "storekeeper-supplier-bill");
  await p.click("button:has-text('Save and match')"); await settle(p);
  const f = await flash(p);
  await p.goto(poUrl); await settle(p);
  const body = await p.locator("main").first().innerText();
  must(/Billed/.test(body), "order is not Billed after the bill");
  must(!await p.locator("a", { hasText: "Enter the supplier's bill" }).isVisible(), "still asks for the supplier's bill after it is entered");
  await shot(p, "storekeeper-po-billed", true);
  return f;
});

await step("E2E-15", "Assign technicians is not offered while parts are still to be issued", async () => {
  const p = await as("priya"); await p.goto(jobUrl); await settle(p);
  must(!has(await btns(p), /^Assign technician/), "Assign technicians shown before the parts are issued");
  must(/Issue the parts/i.test(await nextStep(p)), "next step: " + await nextStep(p));
  await shot(p, "advisor-next-step-issue-parts");
  return await nextStep(p);
});

await step("E2E-16", "Store keeper: issues every stock part from the parts panel; the panel says all parts are issued", async () => {
  const p = await as("anil");
  for (let i = 0; i < 8; i++) {
    await openParts(p);
    const btn = dlg(p).locator("button", { hasText: "Issue to the job" }).first();
    if (!await btn.count()) break;
    if (i === 0) await shot(p, "storekeeper-issue");
    await btn.click(); await settle(p);
  }
  await openParts(p);
  const t = await dlg(p).innerText();
  must(/All parts are issued to the job/.test(t), "not all issued: " + t.slice(0, 300));
  must(!await dlg(p).locator("button", { hasText: /Issue to the job|Receive|Place the order|Transfer from/ }).count(), "action buttons left after everything is issued");
  must(/Parts: all done/.test(await p.locator("button[data-popup=job-parts]").innerText()), "chip not all done");
  must(sql(`SELECT count(*) FROM job_line l JOIN job_card j ON j.id = l.job_card_id WHERE j.id = '${jobUrl.split("/jobs/")[1]}' AND l.line_type = 'part' AND l.issued_qty < l.qty`) === "0", "a part line is not issued in the database");
  await shot(p, "storekeeper-all-parts-issued");
  return "all issued";
});

await step("E2E-17", "Service advisor: assigns the technician; the next step becomes Start the work", async () => {
  const p = await as("priya"); await p.goto(jobUrl); await settle(p);
  must(/Assign technicians/.test(await nextStep(p)), "next step: " + await nextStep(p));
  await openHash(p, "assign-all");
  await dlg(p).locator("label", { hasText: "Ramesh" }).locator("input").check();
  await shot(p, "advisor-assign-technician");
  await dlg(p).locator("button", { hasText: /^Assign$/ }).click(); await settle(p);
  must(/Technicians assigned/.test(await flash(p)), "flash: " + await flash(p));
  must(/Start the work/.test(await nextStep(p)), "next step: " + await nextStep(p));
  must(sql(`SELECT status FROM job_card WHERE id = '${jobUrl.split("/jobs/")[1]}'`) === "approved", "job not Approved once all parts are here");
  await shot(p, "advisor-technician-assigned");
  return await nextStep(p);
});

await step("E2E-18", "Technician: now opens the job card, read-only; the parts panel has no buttons", async () => {
  const p = await as("ramesh"); await p.goto(jobUrl); await settle(p);
  must(/Job card/.test(await p.locator("h1").innerText()), "job card did not open for the assigned technician");
  await openParts(p);
  const b = await btns(p, "dialog[open]");
  must(!has(b, /Issue|Transfer|Order it|Raise purchase order|Receive|Place the order/), "technician sees action buttons: " + b.join(", "));
  await shot(p, "technician-job-card-read-only");
  return "read-only";
});

await step("E2E-19", "Technician: clocks in on My jobs, then Work finished (clock out)", async () => {
  const p = await as("ramesh"); await p.goto(B + "/my-jobs"); await settle(p);
  const card = () => p.locator(".techjob").filter({ hasText: jobNo });
  must(await card().locator("button", { hasText: "Clock in" }).isVisible(), "no Clock in on the assigned job");
  must(!await card().locator("button", { hasText: "Work finished" }).count(), "Work finished shown before clocking in");
  await shot(p, "technician-my-jobs");
  await card().locator("button", { hasText: "Clock in" }).click(); await settle(p);
  must(/Clocked in/.test(await flash(p)), "flash: " + await flash(p));
  must(await card().locator("button", { hasText: "Work finished" }).isVisible(), "no Work finished after clocking in");
  await shot(p, "technician-clocked-in");
  await card().locator("button", { hasText: "Work finished" }).click(); await settle(p);
  await shot(p, "technician-work-finished");
  return await flash(p);
});

const sign = async (p, scope) => { const cv = p.locator(`${scope} canvas`).first(); await cv.scrollIntoViewIfNeeded(); const bb = await cv.boundingBox();
  await p.mouse.move(bb.x + 20, bb.y + 30); await p.mouse.down(); await p.mouse.move(bb.x + 120, bb.y + 60, { steps: 8 }); await p.mouse.move(bb.x + 200, bb.y + 25, { steps: 8 }); await p.mouse.up(); };
let invUrl = "";

await step("E2E-20", "Service advisor: no invoice before the quality check; sends the job to quality check", async () => {
  const p = await as("priya"); await p.goto(jobUrl); await settle(p);
  must(/Send to quality check/.test(await nextStep(p)), "next step: " + await nextStep(p));
  must(!await p.locator("main a", { hasText: "Prepare the invoice" }).count(), "invoice offered before the quality check");
  await shot(p, "advisor-send-to-qc");
  await p.locator(".nextstep button[name=to]", { hasText: "Send to quality check" }).first().click(); await settle(p);
  must(/Record the quality check/.test(await nextStep(p)), "next step: " + await nextStep(p));
  return await nextStep(p);
});

await step("E2E-21", "Technician cannot record the quality check; the branch manager records it (all Done) and the car is Ready", async () => {
  const t = await as("ramesh"); await t.goto(jobUrl); await settle(t);
  must(!await t.locator("button[data-popup=qc-form]:visible").count(), "technician can record the quality check");
  const p = await as("yousef"); await openHash(p, "qc-form");
  for (const x of await dlg(p).locator("select[name^='qc[']").all()) await x.selectOption({ label: "Done" });
  await shot(p, "manager-quality-check");
  await dlg(p).locator("button", { hasText: "Record check" }).click(); await settle(p);
  must(/passed/.test(await flash(p)), "flash: " + await flash(p));
  must(/Prepare the invoice/.test(await nextStep(p)), "next step: " + await nextStep(p));
  await shot(p, "manager-car-ready");
  return await flash(p);
});

await step("E2E-22", "Service advisor: invoice checks all pass (every part issued, the non-stock part included); posts the invoice", async () => {
  const p = await as("priya"); await p.goto(jobUrl); await settle(p);
  await p.locator("main a", { hasText: "Prepare the invoice" }).first().click(); await settle(p);
  must(/Checks: all passed/.test(await p.locator("main").first().innerText()), "invoice checks did not all pass");
  await shot(p, "advisor-invoice-checks", true);
  await p.locator("button", { hasText: "Post invoice" }).click(); await settle(p);
  must(/Invoice YAS-INV-.* posted/.test(await flash(p)), "flash: " + await flash(p));
  invUrl = p.url().split("?")[0];
  await shot(p, "advisor-invoice-posted");
  return await flash(p);
});

await step("E2E-23", "Service advisor: takes the payment in cash; the job shows Paid and the next step is to hand the car over", async () => {
  const p = await as("priya"); await p.goto(invUrl); await settle(p);
  await p.locator("#payment-form select[name=method]").selectOption({ label: "Cash" });
  must(Number(await p.locator("#payment-form input[name=amount]").inputValue()) > 0, "no amount due");
  await p.locator("#payment-form button", { hasText: "Record payment" }).click(); await settle(p);
  must(/Receipt YAS-RC-.* posted/.test(await flash(p)), "flash: " + await flash(p));
  await shot(p, "advisor-payment-recorded");
  await p.goto(jobUrl); await settle(p);
  must(/Hand the car over/.test(await nextStep(p)), "next step: " + await nextStep(p));
  must(!await p.locator("main a", { hasText: "Prepare the invoice" }).count(), "invoice still offered after it is posted");
  return await nextStep(p);
});

await step("E2E-24", "Service advisor: hands the car over with the delivery checklist and the customer's signature", async () => {
  const p = await as("priya"); await p.goto(jobUrl); await settle(p);
  const form = p.locator("form", { has: p.locator("button", { hasText: "Deliver the car" }) });
  for (const c of await form.locator("input[type=checkbox][name^=chk_]").all()) await c.check();
  await form.locator("select[name=old_parts]").selectOption("returned");
  await sign(p, "form:has(button:has-text('Deliver the car'))");
  await shot(p, "advisor-delivery-checklist");
  await form.locator("button", { hasText: "Deliver the car" }).click(); await settle(p);
  const st = sql(`SELECT status FROM job_card WHERE id = '${jobUrl.split("/jobs/")[1]}'`);
  must(["delivered", "closed"].includes(st), "job status after hand-over: " + st);
  await shot(p, "advisor-car-handed-over", true);
  return st;
});

await step("E2E-25", "Admin: sees the finished job card: all steps ticked, parts all done, the order billed, invoice paid", async () => {
  const p = await as("admin"); await p.goto(jobUrl); await settle(p);
  const t = await p.locator("main").first().innerText();
  must(/Parts: all done/.test(t), "parts not all done");
  must(/Received|Billed/.test(t), "purchase order not shown on the job card");
  await shot(p, "admin-job-card-finished", true);
  await p.goto(poUrl); await settle(p);
  must(/Billed/.test(await p.locator("main").first().innerText()) && !await p.locator("a", { hasText: "Enter the supplier's bill" }).count(), "order not Billed for admin");
  await shot(p, "admin-po-billed");
  return "done";
});

console.log(`\n${pass} passed, ${fail} failed`); fs.writeFileSync(`${EV}/state.json`, JSON.stringify({ jobUrl, quoteUrl, trNo, poNo }));
await browser.close(); process.exit(fail ? 1 : 0);
