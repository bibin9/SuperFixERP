// Client, 7 Dec: bulk stock upload with a template (Stock by branch, Bulk upload), in the browser, as every role,
// with a screenshot of each step. Checks that Post shows only while a checked file waits, and is gone once posted.
// Needs the app (B, default :3000) and a fresh demo database (PG_URL). The test files are written to the files dir first.
// Run: node tests/uat/stock-upload.mjs [evidence dir] [files dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || "uat-evidence/stock-upload", FILES = process.argv[3] || `${EV}/files`;
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
fs.mkdirSync(EV, { recursive: true }); fs.mkdirSync(FILES, { recursive: true });
// Test files: an Excel file (numbers stored as numbers, as Excel saves them) and CSV files.
const H = ["Branch","Part no","Description","Brand","Category","Unit","Item type","List price","Tax code","Barcode","Expense account","Quantity","Unit cost"];
const xl = [
  ["EXAMPLE","FLT-AIR-1780","Air filter Corolla","Toyota","filters","EA","Inventory","45","SR","","","24","28.50"],
  ["","BULK-PAD-01","Front brake pads Patrol","Brembo","brakes","SET","Inventory",260,"SR","","",6,140.5],
  ["","BULK-BULB-H4","Headlamp bulb H4","Philips","accessories","EA","Inventory",25,"SR","","",40,9.75],
  ["","BULK-RAGS","Workshop rags (bag)","","consumables","EA","Non-inventory",0,"SR","","","",""],
  ["","BULK-BAD","Wrong category part","","widgets","EA","Inventory",10,"SR","","",1,1],
  ["","BULK-NI-QTY","Non-inventory with qty","","consumables","EA","Non-inventory",0,"SR","","",5,2],
  ["","","","","","","","","","","",3,4],
];
execFileSync("npx", ["tsx", "-e", `require("fs").writeFileSync(${JSON.stringify(FILES + "/anil-opening.xlsx")}, require("./lib/xlsx").toXlsx("Stock upload", ${JSON.stringify(H)}, ${JSON.stringify(xl)}))`], { cwd: process.cwd() });
const csv = (name, lines) => fs.writeFileSync(`${FILES}/${name}`, [H.join(","), ...lines].join("\n") + "\n");
csv("anil-again.csv", [",BULK-PAD-01,,,,,,,,,,2,140.5"]);
csv("all-bad.csv", [",NOT-A-PART,,,,,,,,,,2,5", "ZZZ,BULK-PAD-01,,,,,,,,,,1,1"]);
csv("yousef-receipt.csv", [",BULK-PAD-01,,,,,,,,,,4,150", ",BULK-BULB-H4,,,,,,,,,,10,10"]);
csv("admin-two-branches.csv", ["YAS,BULK-BULB-H4,,,,,,,,,,5,10", "QUS,BULK-PAD-01,,,,,,,,,,2,141", "QUS,BULK-BULB-H4,,,,,,,,,,8,9.5"]);
const browser = await chromium.launch();
const pages = {};
async function as(user, mobile = false) {
  const k = user + (mobile ? ":m" : "");
  if (pages[k]) return pages[k];
  const c = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
  const p = await c.newPage(); p.setDefaultTimeout(15000); p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]);
  return (pages[k] = p);
}
let n = 0, pass = 0, fail = 0;
const shot = async (p, name, full = false) => { n++; await p.screenshot({ path: `${EV}/${String(n).padStart(2, "0")}-${name}.png`, fullPage: full }); };
async function step(id, name, fn) {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).slice(0, 200)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [u, p] of Object.entries(pages)) await p.screenshot({ path: `${EV}/FAIL-${id}-${u.replace(":", "_")}.png` }).catch(() => {}); }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const dlg = (p) => p.locator("dialog[open]");
const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(700); };
const onHand = (part, br) => Number(sql(`SELECT coalesce(sum(b.on_hand),0) FROM stock_balance b JOIN item i ON i.id=b.item_id JOIN branch r ON r.id=b.branch_id WHERE i.part_no='${part}' AND r.code='${br}'`));
async function openUpload(p) { await p.goto(`${B}/stock?t=${Date.now()}#bulk-upload`); await p.waitForTimeout(800); must(await dlg(p).count(), "Bulk upload popup did not open"); return dlg(p); }
async function check(p, file, kind, branch, ref) {
  const d = await openUpload(p);
  if (branch) { const v = await d.locator("select[name=branch_id] option", { hasText: `${branch} ·` }).first().getAttribute("value"); await d.locator("select[name=branch_id]").selectOption(v); }
  await d.locator("select[name=kind]").selectOption(kind);
  if (ref) await d.locator("input[name=ref]").fill(ref);
  await d.locator("input[name=file]").setInputFiles(`${FILES}/${file}`);
  await Promise.all([p.waitForURL(/upload=/), d.locator("button:has-text('Check file')").click()]); await settle(p);
  must(await dlg(p).count(), "review popup did not open");
  return dlg(p);
}
const pills = async (d) => (await d.locator("p .pill").allInnerTexts()).join(" | ");

await step("SU-01", "Store keeper: Stock by branch shows Bulk upload; the popup has the template links, branch, type and file", async () => {
  const p = await as("anil");
  await p.goto(`${B}/stock`); await settle(p);
  must(await p.locator("button:has-text('Bulk upload')").count() === 1, "no Bulk upload button");
  await shot(p, "storekeeper-stock-screen-bulk-upload-button");
  const d = await openUpload(p);
  must(await d.locator("a:has-text('Excel')").count() && await d.locator("a:has-text('CSV')").count() && await d.locator("a:has-text('with all my parts listed')").count(), "template links missing");
  await d.locator("summary:has-text('What each column means')").click();
  await shot(p, "storekeeper-bulk-upload-popup");
  return (await d.locator("select[name=branch_id] option").allInnerTexts()).join(", ");
});

await step("SU-02", "Store keeper: templates download as Excel and CSV (blank with EXAMPLE lines, and with all parts)", async () => {
  const p = await as("anil");
  const out = [];
  for (const q of ["format=xlsx", "format=csv", "format=xlsx&parts=1"]) {
    const r = await p.request.get(`${B}/api/stock/upload-template?${q}`);
    must(r.status() === 200, `${q}: ${r.status()}`);
    const body = await r.body();
    if (q === "format=csv") { const t = body.toString("utf8"); must(/^﻿?Branch,Part no,Description/.test(t) && /EXAMPLE/.test(t), "csv template header"); }
    else must(body.subarray(0, 2).toString() === "PK", "xlsx is not a zip");
    fs.writeFileSync(`${EV}/template-${q.replace(/[=&]/g, "-")}.${q.includes("csv") ? "csv" : "xlsx"}`, body);
    out.push(`${q} ${body.length}B ${r.headers()["content-disposition"]}`);
  }
  return out.join(" · ");
});

let checkedUrl = "";
await step("SU-03", "Store keeper: check an Excel file of opening stock: each line's outcome shown, nothing loaded, Post and Discard offered", async () => {
  const p = await as("anil");
  const before = sql("SELECT count(*) FROM item WHERE part_no LIKE 'BULK-%'");
  const d = await check(p, "anil-opening.xlsx", "opening", "YAS", "Opening 1 Jan");
  checkedUrl = p.url().split("#")[0];
  const s = await pills(d);
  // EXAMPLE line skipped; wrong category, non-inventory with a quantity, and a line without a part no are problems
  must(/3 ready/.test(s) && /3 new part/.test(s) && /1 skipped/.test(s) && /3 with a problem/.test(s), "summary: " + s);
  must(/Part no is empty/.test(await d.innerText()), "empty part no line");
  must(sql("SELECT count(*) FROM item WHERE part_no LIKE 'BULK-%'") === before, "parts created by the check");
  must(await d.locator("button:has-text('Post 3 line(s)')").count() === 1 || await d.locator("button:has-text('Post')").count() === 1, "no Post button");
  must(await d.locator("button:has-text('Discard')").count() === 1, "no Discard button");
  const t = await d.innerText();
  must(/Category "widgets" is not in the list/.test(t) && /non-inventory/i.test(t) && /Example line/.test(t), "line messages");
  await shot(p, "storekeeper-checked-file-every-line");
  return s + " · " + (await d.locator("button:has-text('Post')").innerText());
});

await step("SU-04", "Store keeper: Post loads the stock once; the popup shows each line's result and Post / Discard are gone", async () => {
  const p = await as("anil");
  const d = dlg(p);
  await Promise.all([p.waitForURL(/stock-upload-posted/), d.locator("button:has-text('Post')").click()]); await settle(p);
  const d2 = dlg(p);
  must(await d2.count(), "posted popup not open");
  must(await d2.locator("button:has-text('Post')").count() === 0 && await d2.locator("button:has-text('Discard')").count() === 0, "Post/Discard still shown after posting");
  must(onHand("BULK-PAD-01", "YAS") === 6 && onHand("BULK-BULB-H4", "YAS") === 40, `on hand ${onHand("BULK-PAD-01", "YAS")} / ${onHand("BULK-BULB-H4", "YAS")}`);
  must(sql("SELECT item_type FROM item WHERE part_no='BULK-RAGS'") === "non_stock", "non-inventory item not added");
  must(sql("SELECT count(*) FROM item WHERE part_no IN ('BULK-BAD','BULK-NI-QTY')") === "0", "a refused line was added");
  must(sql("SELECT count(*) FROM journal WHERE source_type='stock_opening' AND narration LIKE 'Opening 1 Jan%'") === "2", "journal not posted");
  await shot(p, "storekeeper-posted-results");
  return (await p.locator(".flash").first().innerText()).trim();
});

await step("SU-05", "Store keeper: the stock list shows the loaded parts; opening the same upload again offers no Post", async () => {
  const p = await as("anil");
  await p.goto(`${B}/stock?q=BULK`); await settle(p);
  const t = await p.locator("main .card table").last().innerText();
  must(/BULK-PAD-01/.test(t) && /BULK-BULB-H4/.test(t), "parts not listed");
  await shot(p, "storekeeper-stock-list-after-upload");
  await p.goto(`${checkedUrl}&t=${Date.now()}#stock-upload-posted`); await p.waitForTimeout(800);
  must(await dlg(p).count() && await dlg(p).locator("button:has-text('Post')").count() === 0, "Post shown on a posted upload");
  // A replay of the post (second press, other tab) loads nothing
  const id = new URL(checkedUrl).searchParams.get("upload");
  must(sql(`SELECT status FROM stock_upload WHERE id='${id}'`) === "posted", "status");
  await shot(p, "storekeeper-reopen-posted-no-post-button");
});

await step("SU-06", "Store keeper: opening stock again for a part already opened is skipped, not loaded twice", async () => {
  const p = await as("anil");
  const d = await check(p, "anil-again.csv", "opening", "YAS");
  const t = await d.innerText();
  must(/already loaded/.test(t) && await d.locator("button:has-text('Post')").count() === 0, "not skipped");
  await shot(p, "storekeeper-opening-already-loaded-skipped");
  await Promise.all([p.waitForURL((u) => !u.search.includes("upload=")), d.locator("button:has-text('Discard')").click()]); await settle(p);
  return (await p.locator(".flash").first().innerText()).trim();
});

await step("SU-07", "Store keeper: a file where every line has a problem: no Post button; Discard; the upload shows as discarded", async () => {
  const p = await as("anil");
  const d = await check(p, "all-bad.csv", "receipt", "YAS");
  must(await d.locator("button:has-text('Post')").count() === 0, "Post shown with nothing to load");
  must(/Branch "ZZZ" not found/.test(await d.innerText()) && /NOT-A-PART is not in the item master/.test(await d.innerText()), "messages");
  await shot(p, "storekeeper-all-lines-refused-no-post");
  const url = p.url().split("#")[0];
  await Promise.all([p.waitForURL((u) => !u.search.includes("upload=")), d.locator("button:has-text('Discard')").click()]); await settle(p);
  await p.goto(`${url}&t=${Date.now()}#stock-upload-checked`); await p.waitForTimeout(800);
  must(/discarded/.test(await dlg(p).innerText()) && await dlg(p).locator("button:has-text('Discard'), button:has-text('Post')").count() === 0, "discarded upload still offers actions");
  await shot(p, "storekeeper-discarded-upload");
});

await step("SU-08", "Store keeper: a wrong file (no header row) is refused in the popup with a plain message", async () => {
  const p = await as("anil");
  fs.writeFileSync(`${FILES}/no-header.csv`, "hello,world\n1,2\n");
  const d = await openUpload(p);
  await d.locator("input[name=file]").setInputFiles(`${FILES}/no-header.csv`);
  await d.locator("button:has-text('Check file')").click(); await settle(p);
  const msg = (await p.locator("dialog[open] .flash.err, .flash.err").first().innerText()).trim();
  must(/header row/.test(msg), msg);
  await shot(p, "storekeeper-wrong-file-refused");
  return msg;
});

await step("SU-09", "Branch manager: receipt without PO from a CSV, with a reference; average cost updated", async () => {
  const p = await as("yousef");
  await p.goto(`${B}/stock`); await settle(p);
  must(await p.locator("button:has-text('Bulk upload')").count() === 1, "no Bulk upload for branch manager");
  const d = await check(p, "yousef-receipt.csv", "receipt", null, "DN-5521");
  must(/2 ready/.test(await pills(d)), await pills(d));
  await shot(p, "branch-manager-checked-receipt");
  await Promise.all([p.waitForURL(/stock-upload-posted/), dlg(p).locator("button:has-text('Post')").click()]); await settle(p);
  must(onHand("BULK-PAD-01", "YAS") === 10, "pad on hand " + onHand("BULK-PAD-01", "YAS"));
  const avg = Number(sql("SELECT b.avg_cost FROM stock_balance b JOIN item i ON i.id=b.item_id JOIN branch r ON r.id=b.branch_id WHERE i.part_no='BULK-PAD-01' AND r.code='YAS'"));
  must(Math.abs(avg - (6 * 140.5 + 4 * 150) / 10) < 0.001, "avg " + avg);
  await shot(p, "branch-manager-posted-receipt");
  return `avg cost ${avg}`;
});

await step("SU-10", "Admin: one file for two branches (YAS and QUS, via the Branch column)", async () => {
  const p = await as("admin");
  const q0 = onHand("BULK-BULB-H4", "QUS");
  const d = await check(p, "admin-two-branches.csv", "receipt", "YAS");
  must(/3 ready/.test(await pills(d)), await pills(d));
  await shot(p, "admin-checked-two-branches");
  await Promise.all([p.waitForURL(/stock-upload-posted/), dlg(p).locator("button:has-text('Post')").click()]); await settle(p);
  must(onHand("BULK-BULB-H4", "QUS") === q0 + 8 && onHand("BULK-PAD-01", "QUS") === 2, "QUS not loaded");
  await shot(p, "admin-posted-two-branches");
  await p.goto(`${B}/stock?q=BULK-BULB`); await settle(p); await shot(p, "admin-stock-by-branch-after");
});

await step("SU-11", "Branch manager of QUS cannot load at YAS from the Branch column", async () => {
  const p = await as("omar");
  fs.writeFileSync(`${FILES}/omar-yas.csv`, "Branch,Part no,Quantity,Unit cost\nYAS,BULK-PAD-01,1,1\nQUS,BULK-PAD-01,1,141\n");
  const d = await check(p, "omar-yas.csv", "receipt");
  must(/You cannot load stock at YAS/.test(await d.innerText()) && /1 ready/.test(await pills(d)), await pills(d));
  await shot(p, "qus-manager-yas-line-refused");
  await d.locator("button:has-text('Discard')").click(); await settle(p);
});

// Bulk upload follows the same permission as the single receipt form on the same screen (Stock, create). In the
// UAT roles the service advisor is a Branch user, who may receive stock; the technician may not.
for (const [u, role] of [["priya", "service-advisor"], ["ramesh", "technician"]]) {
  await step(`SU-12-${u}`, `${role}: Bulk upload shows exactly when the single receipt form does`, async () => {
    const p = await as(u);
    await p.goto(`${B}/stock`); await settle(p);
    const single = await p.locator("summary:has-text('Opening stock or a receipt without a purchase order')").count();
    const bulk = await p.locator("button:has-text('Bulk upload')").count();
    must(single === bulk, `single form ${single}, bulk ${bulk}`);
    await shot(p, `${role}-stock-screen`);
    const r = await p.request.get(`${B}/api/stock/upload-template?format=xlsx`);
    must(bulk ? r.status() === 200 : r.status() === 403, "template status " + r.status());
    return `receipt form ${single ? "shown" : "hidden"}, bulk upload ${bulk ? "shown" : "hidden"}, template ${r.status()}`;
  });
}

await step("SU-13", "Store keeper on a phone: the upload popup and the checked lines are usable", async () => {
  const p = await as("anil", true);
  await openUpload(p); await shot(p, "phone-bulk-upload-popup");
  const d = await check(p, "anil-again.csv", "receipt", "YAS");
  await shot(p, "phone-checked-lines");
  await d.locator("button:has-text('Discard')").click(); await settle(p);
});

console.log(`\n${pass} passed, ${fail} failed, ${n} screenshots in ${EV}`);
await browser.close();
process.exit(fail ? 1 : 0);
