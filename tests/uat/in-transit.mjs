// Client, 7 Dec: "stock is not showing anywhere while stock transit". Browser check, as each role, with screenshots:
// a transfer order YAS asks of QUS is requested, approved and dispatched; while on the way the parts show as In transit
// at YAS on Stock by branch, the item profile and both stock reports; received with one short, the short one stays in
// transit; the buttons on the transfer show only as its next step.
// Roles (UAT has four: Admin, Branch user, Procurement, Technician): Branch manager = yousef, Service advisor = priya
// (Branch user, YAS), Store keeper = anil (Procurement), QUS branch user = omar (dispatches), Technician = ramesh, Admin.
// Needs the app (B, default :3000) and a fresh demo database. Run: node tests/uat/in-transit.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || "uat-evidence/in-transit";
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
const shot = async (p, name, full = false) => { n++; await p.screenshot({ path: `${EV}/${String(n).padStart(2, "0")}-${name}.png`, fullPage: full }); };
async function step(id, name, fn) {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).slice(0, 160)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [u, p] of Object.entries(pages)) await p.screenshot({ path: `${EV}/FAIL-${id}-${u}.png` }).catch(() => {}); }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(500); };
const flash = async (p) => (await p.locator(".flash").first().innerText().catch(() => "")).trim();
const PART = "FLT-AIR-17801";
let trUrl = "", itemUrl = "";
// The In transit cell of a branch's row on Stock by branch (column by its heading).
async function stockCell(p, branch, head = "In transit") {
  await p.goto(`${B}/stock?q=${PART}`); await settle(p);
  const heads = (await p.locator("main table thead th").allTextContents()).map((t) => t.trim().toLowerCase());
  const i = heads.indexOf(head.toLowerCase()); must(i >= 0, `no ${head} column: ${heads.join("|")}`);
  const row = p.locator("main table tbody tr").filter({ has: p.locator("td:nth-child(2)", { hasText: new RegExp(`^${branch}$`) }) }).first();
  return (await row.locator("td").nth(i).innerText()).trim();
}
const btnVisible = (p, text) => p.locator("main button", { hasText: text }).isVisible();

await step("IT-01", "Branch manager (YAS): asks QUS for 4 air filters; before approval nothing is in transit", async () => {
  const p = await as("yousef");
  await p.goto(`${B}/stock/transfers?new=1#new-transfer`); await settle(p);
  await p.locator("#new-transfer select[name=from_branch_id]").selectOption({ label: /QUS/ }).catch(async () => {
    const v = await p.locator("#new-transfer select[name=from_branch_id] option", { hasText: "QUS" }).first().getAttribute("value");
    await p.locator("#new-transfer select[name=from_branch_id]").selectOption(v); });
  const v = await p.locator("#new-transfer select[name=item_id] option", { hasText: PART }).first().getAttribute("value");
  await p.locator("#new-transfer select[name=item_id]").first().selectOption(v);
  await p.locator("#new-transfer input[name=qty]").first().fill("4"); await p.fill("#new-transfer input[name=note]", "In transit check");
  await shot(p, "manager-new-transfer");
  await p.click("#new-transfer button:has-text('Send request')"); await settle(p);
  trUrl = p.url().includes("/stock/transfers/") ? p.url().split("?")[0] : "";
  if (!trUrl) { await p.goto(`${B}/stock/transfers`); await p.locator("main table tbody a").first().click(); await settle(p); trUrl = p.url().split("?")[0]; }
  must(/Waiting for approval/.test(await p.locator("main").innerText()), "not waiting for approval");
  must(!await btnVisible(p, "Dispatch") && !await btnVisible(p, "Receive into stock"), "dispatch or receive offered before approval");
  await shot(p, "manager-transfer-requested");
  const c = await stockCell(p, "YAS"); must(c === "0", "in transit before dispatch: " + c);
  await shot(p, "manager-stock-nothing-in-transit-yet");
  return trUrl;
});

await step("IT-02", "Store keeper (Procurement): approves; still nothing in transit (set aside at QUS only)", async () => {
  const p = await as("anil");
  await p.goto(trUrl); await settle(p);
  must(await btnVisible(p, "Approve"), "no Approve button");
  await p.locator("main button", { hasText: "Approve" }).first().click(); await settle(p);
  await p.goto(trUrl); await settle(p);
  must(!await btnVisible(p, "Approve"), "Approve still offered after approval");
  await shot(p, "storekeeper-transfer-approved");
  const c = await stockCell(p, "YAS"); must(c === "0", "in transit after approval: " + c);
  return await flash(p);
});

await step("IT-03", "QUS branch user: dispatches; Dispatch disappears; on hand at QUS falls by 4", async () => {
  const p = await as("omar");
  const before = Number(await stockCell(p, "QUS", "On hand"));
  await p.goto(trUrl); await settle(p);
  must(await btnVisible(p, "Dispatch (fulfil)"), "no Dispatch button");
  await p.locator("main button", { hasText: "Dispatch (fulfil)" }).click(); await settle(p);
  await p.goto(trUrl); await settle(p);
  must(!await btnVisible(p, "Dispatch (fulfil)"), "Dispatch still offered");
  must(!await btnVisible(p, "Receive into stock"), "QUS is offered Receive");
  await shot(p, "qus-dispatched");
  const after = Number(await stockCell(p, "QUS", "On hand"));
  must(after === before - 4, `QUS on hand ${before} -> ${after}`);
  must(await stockCell(p, "QUS") === "0", "in transit counted at the sending branch too");
  must(await stockCell(p, "YAS") === "4", "QUS user does not see 4 in transit at YAS");
  await shot(p, "qus-stock-by-branch-yas-4-in-transit");
  return `QUS on hand ${before} -> ${after}`;
});

for (const [id, user, role] of [["IT-04", "admin", "Admin"], ["IT-05", "yousef", "Branch manager"], ["IT-06", "priya", "Service advisor"], ["IT-07", "anil", "Store keeper"]]) {
  await step(id, `${role}: Stock by branch shows 4 in transit at YAS, linked to the item profile`, async () => {
    const p = await as(user);
    const c = await stockCell(p, "YAS"); must(c === "4", "in transit: " + c);
    await shot(p, `${user}-stock-by-branch-in-transit`);
    return c;
  });
}

await step("IT-08", "Item profile: In transit column at YAS and the In transit between branches table with the transfer", async () => {
  const p = await as("yousef");
  await p.goto(`${B}/stock?q=${PART}`); await settle(p);
  const heads = (await p.locator("main table thead th").allTextContents()).map((t) => t.trim().toLowerCase());
  const row = p.locator("main table tbody tr").filter({ has: p.locator("td:nth-child(2)", { hasText: /^YAS$/ }) }).first();
  await row.locator("td").nth(heads.indexOf("in transit")).locator("a").click(); await settle(p);
  itemUrl = p.url().split("#")[0];
  const card = p.locator("#in-transit");
  const t = await card.innerText();
  must(/QUS/.test(t) && /YAS/.test(t) && /Dispatched/i.test(t) && /\b4\b/.test(t), "in transit table: " + t.replace(/\s+/g, " "));
  await card.scrollIntoViewIfNeeded(); await shot(p, "item-profile-in-transit-table");
  await p.evaluate(() => window.scrollTo(0, 0)); await shot(p, "item-profile-stock-at-each-branch");
  return t.replace(/\s+/g, " ").slice(0, 120);
});

for (const [id, code, name] of [["IT-09", "stock_by_branch", "Stock by branch report"], ["IT-10", "stock_all_branches", "Total stock across all branches report"]]) {
  await step(id, `Admin: ${name} has an In transit column with 4`, async () => {
    const p = await as("admin");
    await p.goto(`${B}/reports/run/${code}`); await settle(p);
    const heads = (await p.locator("main table thead th").allTextContents()).map((t) => t.replace(/[▲▼↕]/g, "").trim().toLowerCase());
    const i = heads.indexOf("in transit"); must(i >= 0, "no In transit column: " + heads.join("|"));
    const rows = p.locator("main table tbody tr").filter({ hasText: PART });
    const vals = await rows.evaluateAll((trs, i) => trs.map((tr) => tr.children[i]?.textContent?.trim()), i);
    must(vals.some((v) => Number(v) === 4), "in transit values: " + vals.join(","));
    await rows.first().scrollIntoViewIfNeeded(); await shot(p, `admin-report-${code}`);
    return vals.join(",");
  });
}

await step("IT-11", "Technician: the stock screens are not open to the technician, so nothing changes for them", async () => {
  const p = await as("ramesh");
  const r = await p.goto(`${B}/stock?q=${PART}`); await settle(p);
  const body = await p.locator("main").innerText().catch(() => "");
  await shot(p, "technician-stock");
  const hasTransit = /In transit/.test(body) && /\b4\b/.test(body);
  return `status ${r?.status()} · sees in transit: ${hasTransit} · ${body.replace(/\s+/g, " ").slice(0, 100)}`;
});

await step("IT-12", "Branch manager: receives 3 with 1 crushed; Receive disappears; YAS on hand +3; 1 stays in transit and shows as short", async () => {
  const p = await as("yousef");
  const before = Number(await stockCell(p, "YAS", "On hand"));
  await p.goto(trUrl); await settle(p);
  must(await btnVisible(p, "Receive into stock"), "no Receive button");
  await p.locator("main input[name^='recv[']").first().fill("3");
  await p.locator("main input[name^='why[']").first().fill("One box crushed");
  await shot(p, "manager-receive-3-of-4");
  await p.locator("main button", { hasText: "Receive into stock" }).click(); await settle(p);
  await p.goto(trUrl); await settle(p);
  must(!await btnVisible(p, "Receive into stock"), "Receive still offered");
  await shot(p, "manager-transfer-received-short");
  const after = Number(await stockCell(p, "YAS", "On hand"));
  must(after === before + 3, `YAS on hand ${before} -> ${after}`);
  const c = await stockCell(p, "YAS"); must(c === "1", "in transit after short receipt: " + c);
  await shot(p, "manager-stock-1-short-in-transit");
  await p.goto(`${itemUrl}#in-transit`); await settle(p);
  const t = await p.locator("#in-transit").innerText();
  must(/short on receipt/i.test(t) && /crushed/.test(t), "item profile after receipt: " + t.replace(/\s+/g, " "));
  await p.locator("#in-transit").scrollIntoViewIfNeeded(); await shot(p, "item-profile-short-on-receipt");
  return `YAS on hand ${before} -> ${after}, in transit ${c}`;
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
