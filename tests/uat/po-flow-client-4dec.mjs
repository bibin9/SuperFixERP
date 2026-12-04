// Client, 4 Dec, purchase order feedback, in the browser: Home button outside the menu, a new order made like a
// transfer order, Save order then Receive into stock / Pending receipt, Pending billing, the bill posted (Billed,
// Unpaid), paid from the bill (Paid), an advance against an order, the GL impact, On order on the item, Recent
// documents, and Edit on a saved voucher. Needs the app on :3000 and a fresh demo database.
// Run: node tests/uat/po-flow-client-4dec.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import { inlinePopups } from "./inline-popups.mjs";
const { chromium } = require("playwright");
const B = "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence";
(await import("node:fs")).mkdirSync(EV, { recursive: true });
const browser = await chromium.launch();
let failed = 0;
async function as(user) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }); await c.addInitScript(inlinePopups); const p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]);
  return p;
}
const settle = (p) => p.waitForLoadState("networkidle");
const flash = async (p) => (await p.locator(".flash").first().innerText().catch(() => "")).trim();
const body = (p) => p.locator("main").first().innerText();
async function step(name, fn) {
  try { const r = await fn(); console.log("PASS", name, r ? `· ${String(r).slice(0, 140)}` : ""); }
  catch (e) { failed++; console.log("FAIL", name, String(e.message ?? e).split("\n")[0]); for (const p of [globalThis.anilP, globalThis.maryamP]) if (p) await p.screenshot({ path: `${EV}/fail-${name.slice(0, 2).trim()}-${p === globalThis.anilP ? "anil" : "maryam"}.png` }).catch(() => {}); }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };

const anil = await as("anil"); globalThis.anilP = anil;
let poUrl, poNo;
await step("1. Home is a button of its own in the top bar, outside the menu", async () => {
  await anil.goto(B + "/stock");
  const home = anil.locator(".tbar a.homebtn");
  must(await home.isVisible(), "no Home button in the bar");
  await home.click(); await anil.waitForURL(B + "/"); await settle(anil);
  await anil.screenshot({ path: `${EV}/01-home-button.png` });
  return anil.url();
});
await step("2. New purchase order like a transfer order: supplier and two parts on one form, Save order", async () => {
  await anil.goto(B + "/purchasing"); await anil.click("a:has-text('+ New purchase order')"); await settle(anil);
  const card = anil.locator("#new-po");
  await card.locator("select[name=supplier_id]").selectOption({ label: "Bridgestone Middle East" });
  const pick = async (i, text) => { const sel = card.locator("select[name=item_id]").nth(i); const v = await sel.locator("option", { hasText: text }).first().getAttribute("value"); await sel.selectOption(v); };
  await pick(0, "TYR-2656517"); await card.locator("input[name=qty]").nth(0).fill("8"); await card.locator("input[name=unit_price]").nth(0).fill("285");
  await card.locator("button:has-text('Add another part')").click();
  await pick(1, "FLT-OIL-90915"); await card.locator("input[name=qty]").nth(1).fill("10"); await card.locator("input[name=unit_price]").nth(1).fill("20");
  await anil.screenshot({ path: `${EV}/02-new-po-form.png` });
  await Promise.all([anil.waitForURL(/\/purchasing\/[0-9a-f-]{36}/), card.locator("button:has-text('Save order')").click()]); await settle(anil);
  poUrl = anil.url().split("?")[0]; poNo = (await anil.locator("h1").innerText()).replace("Purchase order ", "");
  const f = await flash(anil);
  await anil.screenshot({ path: `${EV}/03-po-saved-next-steps.png` });
  must(/Pending receipt/.test(await body(anil)), "stage Pending receipt not shown");
  must(await anil.locator("a:has-text('Receive into stock')").isVisible() && await anil.locator("a:has-text('Pending receipt')").isVisible(), "the two buttons are missing");
  return f;
});
await step("5. Pending receipt keeps the order open and lists it; Receive into stock is on the list too", async () => {
  await Promise.all([anil.waitForURL(/status=pending_receipt/), anil.locator("#po-next a", { hasText: "Pending receipt" }).click()]); await settle(anil);
  const btn = anil.locator("main tr:visible", { hasText: poNo }).locator("a:visible", { hasText: "Receive into stock" });
  await btn.waitFor();
  await anil.screenshot({ path: `${EV}/04-pending-receipt-list.png` });
  await Promise.all([anil.waitForURL(/#receive/), btn.click()]); await settle(anil);
  return anil.url();
});
await step("6. Receive everything into stock: the order shows Pending billing; GL impact listed (item 11)", async () => {
  await anil.goto(poUrl); await anil.locator("#po-next a", { hasText: "Receive into stock" }).click();
  await anil.locator("#receive button:has-text('Receive into stock')").click(); await settle(anil);
  const t = await body(anil);
  must(/Pending billing/.test(t), "stage not Pending billing: " + (await flash(anil)));
  return await flash(anil);
});
const maryam = await as("maryam"); globalThis.maryamP = maryam;
await step("11. GL impact of the receipt on the order (accountant): Dr Inventory, Cr Goods received not invoiced", async () => {
  await maryam.goto(poUrl); await settle(maryam); await maryam.locator("#gl").scrollIntoViewIfNeeded();
  const gl = await maryam.locator("#gl").innerText();
  must(/1300 · Inventory/.test(gl) && /2100 · Goods received not invoiced/.test(gl), "GL lines missing: " + gl.slice(0, 200));
  await maryam.locator("#gl").screenshot({ path: `${EV}/05-gl-impact-receipt.png` });
  return "Inventory and GRNI shown";
});
let billUrl;
await step("8. The supplier's bill is posted: order Billed, payment Unpaid", async () => {
  // From the order's own "Enter the supplier's bill" button: this order's received lines are filled in.
  await maryam.goto(poUrl); await maryam.click("a:has-text(\"Enter the supplier's bill\")"); await settle(maryam);
  await maryam.fill("input[name=supplier_invoice_no]", "BS-PO-4DEC-1");
  await Promise.all([maryam.waitForURL(/\/purchasing\/bills\/[0-9a-f-]{36}/), maryam.click("button:has-text('Save and match')")]); await settle(maryam);
  billUrl = maryam.url().split("?")[0];
  must(/\/purchasing\/bills\/[0-9a-f-]{36}$/.test(billUrl), "bill not saved: " + (await flash(maryam)));
  must(/Unpaid/.test(await body(maryam)), "bill not shown as Unpaid");
  await maryam.goto(poUrl); await settle(maryam);
  const t = await maryam.locator("h1 + * , .ph-actions").first().innerText().catch(() => "");
  const all = await body(maryam);
  must(/Billed/.test(all) && /Unpaid/.test(all), "order not Billed / Unpaid " + t);
  await maryam.screenshot({ path: `${EV}/06-po-billed-unpaid.png` });
  return "Billed · Unpaid";
});
await step("9. Pay the bill from the bill itself: Paid", async () => {
  await maryam.goto(billUrl); await maryam.click("button:has-text('Pay this bill')");
  const dlg = maryam.locator("dialog[open]");
  await dlg.locator("input[name=reference]").fill("TT-4DEC-1");
  await maryam.screenshot({ path: `${EV}/07-pay-bill-popup.png` });
  await dlg.locator("button:has-text('Post payment')").click(); await settle(maryam);
  must(/Paid/.test(await body(maryam)), "bill not Paid: " + (await flash(maryam)));
  await maryam.goto(poUrl); await settle(maryam);
  must(/\bPaid\b/.test(await maryam.locator(".ph-actions").first().innerText()), "order not Paid");
  return await flash(maryam);
});
await step("7. An advance to the supplier against a new order", async () => {
  await anil.goto(B + "/purchasing?new=1#new-po");
  const card = anil.locator("#new-po");
  await card.locator("select[name=supplier_id]").selectOption({ label: "Bridgestone Middle East" });
  const sel = card.locator("select[name=item_id]").first(); await sel.selectOption(await sel.locator("option", { hasText: "FLT-OIL-90915" }).first().getAttribute("value"));
  await card.locator("input[name=qty]").first().fill("5"); await card.locator("input[name=unit_price]").first().fill("20");
  await Promise.all([anil.waitForURL(/\/purchasing\/[0-9a-f-]{36}/), card.locator("button:has-text('Save order')").click()]); await settle(anil);
  const url = anil.url().split("?")[0];
  await maryam.goto(url); await maryam.click("button:has-text('Pay advance to supplier')");
  const dlg = maryam.locator("dialog[open]"); await dlg.locator("input[name=amount]").fill("50"); await dlg.locator("input[name=reference]").fill("ADV-4DEC");
  await maryam.screenshot({ path: `${EV}/08-advance-popup.png` });
  await dlg.locator("button:has-text('Pay advance')").click(); await settle(maryam);
  const t = await maryam.locator("#money").innerText();
  must(/ADV|PMT|PAY|-SP-/.test(t) || /50\.00/.test(t), "advance not listed");
  await maryam.locator("#money").screenshot({ path: `${EV}/09-advance-on-po.png` });
  return await flash(maryam);
});
await step("3. On order quantity on the item profile and Stock by branch", async () => {
  await anil.goto(B + "/stock?q=FLT-OIL-90915"); await settle(anil);
  must(/On order/i.test(await anil.locator("main table thead", { hasText: /Free/i }).first().innerText()), "no On order column");
  await Promise.all([anil.waitForURL(/\/stock\/items\//), anil.locator("a:has-text('Item profile')").first().click()]); await settle(anil);
  const t = await body(anil);
  must(/On order from suppliers/.test(t) && /On order/.test(t), "no On order on the item");
  await anil.screenshot({ path: `${EV}/10-item-on-order.png`, fullPage: true });
  return "shown";
});
await step("4. Recent documents: the orders opened are listed and open again", async () => {
  await anil.click("summary:has-text('Recent')"); await anil.locator(".rd-pop a").first().waitFor();
  const t = await anil.locator(".rd-pop").innerText();
  must(/Purchase order/.test(t), "recent list empty: " + t);
  await anil.screenshot({ path: `${EV}/11-recent-documents.png` });
  await Promise.all([anil.waitForURL((u) => poUrl.endsWith(u.pathname)), anil.locator(".rd-pop a").filter({ hasText: poNo }).first().click()]); await settle(anil);
  must(anil.url().startsWith(poUrl), "did not open the order");
  return t.split("\n").slice(0, 4).join(" | ");
});
await step("10. Edit a saved voucher: the corrected voucher replaces it", async () => {
  await maryam.goto(B + "/accounts/vouchers/new");
  await maryam.fill("input[name=narration]", "Office supplies");
  const acct = async (i, code) => { const s = maryam.locator(`select[name=acct_${i}]`); await s.selectOption(await s.locator("option", { hasText: `${code} ·` }).first().getAttribute("value")); };
  await acct(0, "5400"); await maryam.fill("input[name=dr_0]", "100"); await acct(1, "1105"); await maryam.fill("input[name=cr_1]", "100");
  await maryam.click("button:has-text('Submit for approval')"); await maryam.waitForURL(/\/accounts\/vouchers\/[0-9a-f-]{36}/); await settle(maryam);
  const vUrl = maryam.url().split("?")[0];
  const edit = maryam.locator(".ph-actions a", { hasText: /^Edit$/ });
  must(await edit.isVisible(), "no Edit button on the saved voucher");
  await maryam.screenshot({ path: `${EV}/12-voucher-edit-button.png` });
  await Promise.all([maryam.waitForURL(/vouchers\/new\?edit=/), edit.click()]); await settle(maryam);
  must((await maryam.locator("input[name=dr_0]").inputValue()) === "100.00", "the form is not filled with the voucher");
  await maryam.fill("input[name=dr_0]", "120"); await maryam.fill("input[name=cr_1]", "120");
  await maryam.screenshot({ path: `${EV}/13-voucher-edit-form.png` });
  await maryam.click("button:has-text('Save corrected voucher')"); await maryam.waitForURL((u) => u.pathname !== new URL(vUrl).pathname && /vouchers\/[0-9a-f-]{36}/.test(u.pathname)); await settle(maryam);
  const f = await flash(maryam);
  await maryam.goto(vUrl); await settle(maryam);
  await maryam.screenshot({ path: `${EV}/14-voucher-old-amended.png` });
  const t = await body(maryam);
  must(/Amended|Edited|correction/i.test(t), "old voucher not marked");
  return f;
});
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
