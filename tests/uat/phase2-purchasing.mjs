// Phase 2 purchasing flow in the browser: PO (approval only when the setting is on, UAT 3 Dec), partial goods receipt,
// supplier bill matched to the receipt, and a petty cash spend. Needs the app on :3000 and a fresh demo database.
// Run: node tests/uat/phase2-purchasing.mjs
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import { inlinePopups } from "./inline-popups.mjs";
const { chromium } = require("playwright");
const B = "http://localhost:3000", PW = "Superfix@2026", EV = process.env.EVIDENCE_DIR || "uat-evidence"; (await import("node:fs")).mkdirSync(EV, { recursive: true });
const browser = await chromium.launch();
async function as(user) {
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } }); await c.addInitScript(inlinePopups); const p = await c.newPage(); p.setDefaultTimeout(10000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL(`${B}/`), p.click("button:has-text('Sign in')")]); return p;
}
const settle = async (p) => { await p.waitForTimeout(1200); await p.waitForLoadState("networkidle"); };
const flash = async (p) => (await p.locator(".flash").allInnerTexts()).join(" | ");
const step = async (name, fn) => { try { const r = await fn(); console.log("PASS", name, r ?? ""); } catch (e) { console.log("FAIL", name, String(e.message).split("\n")[0]); } };
let poUrl, poNo;
const must = (c, m) => { if (!c) throw new Error(m); };
// Today's screens (client 4 Dec): one New purchase order form with the parts, Save order; approvals go to the Admin
// (four roles); receiving is on the order (#receive); the bill starts from the order's "Enter the supplier's bill".
const anil = await as("anil");
await step("create PO with a line", async () => {
  await anil.goto(B + "/purchasing"); await anil.click("a:has-text('+ New purchase order')"); await settle(anil);
  const card = anil.locator("#new-po"); await card.locator("select[name=supplier_id]").selectOption({ label: "Bridgestone Middle East" });
  const sel = card.locator("select[name=item_id]").first(); await sel.selectOption(await sel.locator("option", { hasText: "TYR-2656517" }).first().getAttribute("value"));
  await card.locator("input[name=qty]").first().fill("20"); await card.locator("input[name=unit_price]").first().fill("285");
  await Promise.all([anil.waitForURL(/\/purchasing\/[0-9a-f-]{36}/), card.locator("button:has-text('Save order')").click()]); await settle(anil);
  poUrl = anil.url().split("?")[0]; poNo = (await anil.locator("h1").innerText()).replace("Purchase order ", "").trim();
  await anil.screenshot({ path: `${EV}/po-submitted.png`, fullPage: true }); return poNo + ": " + await flash(anil);
});
const admin = await as("admin");
// UAT, 3 Dec: purchase orders need no approval unless the setting purchasing.po_approval is on (lib/services/purchasing.ts).
await step("approval only when the purchase order approval setting is on", async () => {
  await anil.goto(poUrl); const st = await anil.locator("main").first().innerText();
    if (!/waiting for approval|pending approval|sent for approval/i.test(st)) return "setting off: no approval needed, order is " + "(" + (st.match(/Pending receipt|Approved/)?.[0] ?? "") + ")";
  await admin.goto(B + "/approvals"); const row = admin.locator("main div").filter({ hasText: poNo }).filter({ has: admin.locator("button:has-text('Reject')") }).last();
  must(await row.count(), poNo + " not in the Admin's approvals"); await row.locator("button", { hasText: /^Approve$/ }).click(); await settle(admin); return await flash(admin);
});
await step("partial receipt with damage", async () => {
  await anil.goto(poUrl + "#receive"); await settle(anil); const t = await anil.locator("body").innerText(); if (/waiting for approval|pending approval/i.test(t)) throw new Error("PO not approved");
  await anil.locator("input[name^='qty[']").first().fill("12"); await anil.locator("input[name^='damaged[']").first().fill("1"); await anil.fill("input[name=delivery_note]", "DN-5521");
  await anil.locator("#receive button:has-text('Receive into stock')").click(); await settle(anil); await anil.screenshot({ path: `${EV}/po-received.png`, fullPage: true });
  const s = await anil.locator("body").innerText(); if (!/Partly received|Partially received/i.test(s)) throw new Error("status not partly received: " + (await flash(anil)));
  return await flash(anil);
});
const maryam = await as("maryam");
await step("bill matched to receipt", async () => {
  await maryam.goto(poUrl); await maryam.click("a:has-text(\"Enter the supplier's bill\")"); await settle(maryam);
  await maryam.fill("input[name=supplier_invoice_no]", "BR-INV-8841"); const q = maryam.locator("input[name^='bq[']"); if (!(await q.count())) throw new Error("no received lines to bill");
  await q.first().fill("12"); await maryam.click("button:has-text('Save and match')"); await settle(maryam); await maryam.screenshot({ path: `${EV}/bill.png`, fullPage: true }); const f = await flash(maryam); if (!/posted/i.test(f)) throw new Error("not matched: " + f); return f;
});
await step("duplicate supplier invoice refused", async () => {
  await maryam.goto(B + "/purchasing/bills"); const sup = maryam.locator("form[action='/purchasing/bills/new'] select[name=supplier_id]");
  await sup.selectOption(await sup.locator("option", { hasText: "Bridgestone Middle East" }).first().getAttribute("value"));
  await Promise.all([maryam.waitForURL(/bills\/new/), maryam.locator("form[action='/purchasing/bills/new'] button:not([type=button])").first().click()]); await settle(maryam);
  await maryam.fill("input[name=supplier_invoice_no]", "BR-INV-8841"); await maryam.fill("input[name=x_description]", "Delivery charge"); await maryam.fill("input[name=x_unit_price]", "50");
  await maryam.click("button:has-text('Save and match')"); await settle(maryam); const f = await flash(maryam); if (!/already|duplicate/i.test(f)) throw new Error("not refused: " + f); return f;
});
await step("petty cash page", async () => { await anil.goto(B + "/purchasing/petty-cash"); await anil.screenshot({ path: `${EV}/petty.png`, fullPage: true }); return (await anil.locator("h1").innerText()); });
await browser.close();
