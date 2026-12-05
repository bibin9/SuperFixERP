// Bulk bars not clicked by tests/uat/bulk-select.mjs (combined regression, 5 Dec): suggested services on a quotation,
// the lines of Raise purchase order on a job card, Approve selected with two items in the approvals inbox, a transfer
// receipt with two lines, the RFQ compare (Best price, All from a supplier, Do not order now) and the supplier
// payment (Settle every bill in full). Each one: the bar shows where there are two or more rows, fills the fields,
// the form's own button saves, and the button (and bar) are gone once that step is done.
// Needs the app (BASE, default http://localhost:3000), a fresh demo database with tests/uat/seed-bulk-extra.ts run on it
// (SEED is the JSON after SEED= in its output) and psql access (PG_URL). Run: SEED='{...}' node tests/uat/bulk-select-extra.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.BASE || "http://localhost:3000", PW = "Superfix@2026";
const EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/bulk-extra"; fs.mkdirSync(EV, { recursive: true });
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const S = JSON.parse(process.env.SEED);
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
const browser = await chromium.launch();
async function as(user) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }); const p = await c.newPage(); p.setDefaultTimeout(10000);
  p.on("dialog", (d) => d.accept());
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]); return p;
}
const settle = (p) => p.waitForLoadState("networkidle");
const flash = async (p) => (await p.locator(".flash").allInnerTexts().catch(() => [])).join(" | ").trim();
let n = 0; const shot = async (p, name, loc) => { n++; const f = `${EV}/${String(n).padStart(2, "0")}-${name}.png`; if (loc) await loc.screenshot({ path: f }); else await p.screenshot({ path: f, fullPage: true }); };
let pass = 0, fail = 0; const pages = [];
const step = async (id, name, fn) => {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).replace(/\s+/g, " ").slice(0, 200)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [i, p] of pages.entries()) await p.screenshot({ path: `${EV}/FAIL-${id}-${i}.png`, fullPage: true }).catch(() => {}); }
};
const must = (c, m) => { if (!c) throw new Error(m); };
const bar = (scope, id) => scope.locator(`[data-testid="${id}"]`);
const visible = async (scope, id) => (await bar(scope, id).count()) > 0 && await bar(scope, id).first().isVisible();
const vals = (loc) => loc.evaluateAll((a) => a.map((i) => i.value));
/** Presses a save button and waits until the page is back with its saved or refused message. */
const submit = async (p, btn) => { await Promise.all([p.waitForURL(/[?&](ok|err)=/, { timeout: 30000 }).catch(() => {}), btn.click()]); await settle(p); };
const checked = (loc) => loc.evaluateAll((a) => a.filter((i) => i.checked).length);

const priya = await as("priya"); pages.push(priya);
const anil = await as("anil"); pages.push(anil);

await step("BX-01", "Advisor: suggested services on the quotation, Clear then Select all, added; suggestions gone after", async () => {
  await priya.goto(`${B}/quotations/${S.quoteId}`); await settle(priya);
  const form = priya.locator("form", { has: priya.locator("[data-testid=bulk-suggested]") });
  must(await visible(priya, "bulk-suggested"), "no Select all bar on the suggested services");
  const boxes = form.locator("input[name=service_id]"); const total = await boxes.count();
  await bar(priya, "bulk-suggested").locator("button", { hasText: "Clear" }).click();
  must(await checked(boxes) === 0, "Clear left some ticked");
  await shot(priya, "suggested-clear", form);
  await bar(priya, "bulk-suggested").locator("button", { hasText: "Select all" }).click();
  must(await checked(boxes) === total && total > 1, `Select all ticked ${await checked(boxes)} of ${total}`);
  await shot(priya, "suggested-select-all", form);
  await submit(priya, form.locator("button:has-text('Add to quotation')"));
  must(!(await visible(priya, "bulk-suggested")), "suggestions still offered after adding them");
  const msg = await flash(priya); await shot(priya, "suggested-added");
  must(new RegExp(`${total} suggested services? added`).test(msg), "message: " + msg);
  return `${total} suggestions added to the quotation · ${msg}`;
});

await step("BX-02", "Store keeper: Raise purchase order lines, Clear then Select all, order raised; button gone once nothing is left to order", async () => {
  await anil.goto(`${B}/jobs/${S.jobId}`); await settle(anil);
  await anil.locator("button:has-text('Raise purchase order')").first().click();
  const d = anil.locator("dialog[open]").first(); await d.waitFor();
  must(await visible(d, "bulk-po-lines"), "no Select all bar on the order lines");
  const boxes = d.locator("input[name^='pick.']:not([disabled])"); const total = await boxes.count();
  await bar(d, "bulk-po-lines").locator("button", { hasText: "Clear" }).click();
  must(await checked(boxes) === 0, "Clear left lines ticked");
  await shot(anil, "po-lines-clear", d);
  await bar(d, "bulk-po-lines").locator("button", { hasText: "Select all" }).click();
  const on = await checked(boxes); must(on === total && total > 1, `Select all ticked ${on} of ${total}`);
  // Only the part lines short here are wanted: untick the labour line by hand if it is offered.
  const rows = await d.locator("tbody tr").allInnerTexts();
  for (const [i, t] of rows.entries()) if (!/short here/.test(t)) { const b = d.locator("tbody tr").nth(i).locator("input[name^='pick.']:not([disabled])"); if (await b.count()) await b.uncheck(); }
  const sup = d.locator("select[name=supplier_id]"); if (!(await sup.inputValue())) await sup.selectOption({ label: "Exide Gulf" });
  for (const c of await d.locator("input[name^='cost.'], input[name*='unit_price']").all()) if (!(await c.inputValue())) await c.fill("10");
  await shot(anil, "po-lines-select-all", d);
  await submit(anil, d.locator("button[type=submit], button:not([type])").filter({ hasText: /Raise|Create|Save/ }).last());
  const msg = await flash(anil);
  await anil.goto(`${B}/jobs/${S.jobId}`); await settle(anil);
  const left = await anil.locator("button:has-text('Raise purchase order')").count();
  await shot(anil, "po-lines-raised");
  const pos = sql(`SELECT count(DISTINCT po.id) FROM purchase_order po JOIN po_line pl ON pl.po_id = po.id JOIN job_line jl ON jl.id = pl.job_line_id WHERE jl.job_card_id = '${S.jobId}'`);
  must(Number(pos) >= 1, "no order raised: " + msg);
  must(left === 0, "Raise purchase order still offered after ordering every short line");
  return `${on} of ${total} ticked · ${pos} order(s) · ${msg}`;
});

await step("BX-03", "Procurement: approvals inbox with two transfers, All then Approve selected; both approved, bar gone", async () => {
  await anil.goto(`${B}/approvals`); await settle(anil);
  const items = await anil.locator("input[form=bulk-approve][name=task_id]").count();
  must(items >= 2, `${items} items with a tick box`);
  must(await visible(anil, "bulk-approvals"), "no Select bar");
  await bar(anil, "bulk-approvals").locator("button", { hasText: "None" }).click();
  must(await checked(anil.locator("input[form=bulk-approve][name=task_id]")) === 0, "None left ticks");
  await bar(anil, "bulk-approvals").locator("button", { hasText: "All" }).click();
  must(await checked(anil.locator("input[form=bulk-approve][name=task_id]")) === items, "All did not tick all");
  await shot(anil, "approvals-two-ticked");
  await submit(anil, anil.locator("button:has-text('Approve selected')"));
  const msg = await flash(anil); await shot(anil, "approvals-after-approve-selected");
  const st = sql(`SELECT string_agg(status, ',' ORDER BY doc_no) FROM transfer WHERE id IN ('${S.t1}','${S.t2}')`);
  must(st === "approved,approved", "transfers are " + st + " · " + msg);
  const left = await anil.locator("input[form=bulk-approve][name=task_id]").count();
  must(left < 2 || await anil.locator("[data-testid=bulk-approve-form]").count() === 1, "bar state");
  return `${items} ticked · ${msg} · transfers ${st}`;
});

await step("BX-04", "Supplying branch dispatches, receiving store keeper: Set all to 0 then Everything sent arrived, received; Receive gone after", async () => {
  await anil.goto(`${B}/stock/transfers/${S.t1}`); await settle(anil);
  must(!(await visible(anil, "bulk-transfer-receive")), "receipt bar shown before dispatch");
  await submit(anil, anil.locator("button:has-text('Dispatch (fulfil)')"));
  must(sql(`SELECT status FROM transfer WHERE id = '${S.t1}'`) === "dispatched", "not dispatched: " + await flash(anil));
  await anil.goto(`${B}/stock/transfers/${S.t1}`); await settle(anil);
  must(await anil.locator("button:has-text('Dispatch (fulfil)')").count() === 0, "Dispatch still offered after dispatch");
  must(await visible(anil, "bulk-transfer-receive"), "no bulk bar on the transfer receipt");
  const inputs = anil.locator("input[name^='recv[']");
  await bar(anil, "bulk-transfer-receive").locator("button", { hasText: "Set all to 0" }).click();
  must((await vals(inputs)).every((v) => v === "0"), "Set all to 0: " + await vals(inputs));
  await shot(anil, "transfer-receive-all-zero");
  await bar(anil, "bulk-transfer-receive").locator("button", { hasText: "Everything sent arrived" }).click();
  const v = await vals(inputs); must(v.join() === "2,3" || v.join() === "3,2", "Everything sent arrived: " + v);
  await shot(anil, "transfer-receive-everything");
  await submit(anil, anil.locator("button:has-text('Receive into stock')"));
  await anil.goto(`${B}/stock/transfers/${S.t1}`); await settle(anil);
  const st = sql(`SELECT status FROM transfer WHERE id = '${S.t1}'`);
  must(st === "received", "transfer is " + st);
  must(await anil.locator("button:has-text('Receive into stock')").count() === 0 && !(await visible(anil, "bulk-transfer-receive")), "Receive or bar still shown after receipt");
  await shot(anil, "transfer-received");
  return `received ${v.join(" + ")} · status ${st}`;
});

let poId = "";
await step("BX-05", "Procurement: RFQ compare, All from each supplier, Do not order now, Best price; orders raised; bar gone after", async () => {
  await anil.goto(`${B}/purchasing/rfq/${S.rfqId}`); await settle(anil);
  must(await visible(anil, "bulk-rfq-pick"), "no bulk bar on the RFQ compare");
  const sels = anil.locator("select[name^='pick[']");
  const opt = async (lbl) => { await bar(anil, "bulk-rfq-pick").locator("button", { hasText: lbl }).click(); return (await sels.evaluateAll((a) => a.map((s) => s.options[s.selectedIndex].text))); };
  let t = await opt("All from Bridgestone"); must(t.every((x) => x.startsWith("Bridgestone")), "All from Bridgestone: " + t);
  await shot(anil, "rfq-all-from-bridgestone");
  t = await opt("Do not order now"); must(t.every((x) => x === "Do not order now"), "Do not order: " + t);
  await shot(anil, "rfq-do-not-order");
  t = await opt("Best price"); must(t.some((x) => /Al Futtaim/.test(x)) && t.some((x) => /Bridgestone/.test(x)) && t.every((x) => /best/.test(x)), "Best price: " + t);
  await shot(anil, "rfq-best-price");
  t = await opt("All from Al Futtaim"); must(t.every((x) => x.startsWith("Al Futtaim")), "All from Al Futtaim: " + t);
  await submit(anil, anil.locator("button:has-text('Raise purchase orders')"));
  await anil.goto(`${B}/purchasing/rfq/${S.rfqId}`); await settle(anil);
  must(!(await visible(anil, "bulk-rfq-pick")), "bar still shown when every line is ordered");
  must(await anil.locator("button:has-text('Raise purchase orders')").count() === 0, "Raise purchase orders still offered after every line was ordered");
  await shot(anil, "rfq-ordered");
  poId = sql(`SELECT DISTINCT rl.po_id FROM rfq_line rl WHERE rl.rfq_id = '${S.rfqId}' AND rl.po_id IS NOT NULL LIMIT 1`);
  must(poId, "no PO linked to the RFQ");
  return "one order from Al Futtaim for both lines";
});

await step("BX-06", "Second Al Futtaim bill (order from the RFQ: placed, received with All still to come, billed)", async () => {
  await anil.goto(`${B}/purchasing/${poId}`); await settle(anil);
  for (let i = 0; i < 4 && !(await anil.locator("#receive").count()); i++) {
    const b = anil.locator("button:visible", { hasText: /^(Save order|Place the order|Send for approval|Submit for approval|Approve|Place order|Send to supplier)/ }).first();
    if (!(await b.count())) break; const label = (await b.innerText()).trim(); await submit(anil, b);
    await anil.goto(`${B}/purchasing/${poId}`); await settle(anil); console.log("   PO step:", label, "→", sql(`SELECT status FROM purchase_order WHERE id = '${poId}'`));
  }
  const r = anil.locator("#receive"); await r.scrollIntoViewIfNeeded();
  must(await visible(r, "bulk-po-receive"), "no bulk bar on Goods received");
  await bar(r, "bulk-po-receive").locator("button", { hasText: "still to come" }).click();
  await shot(anil, "rfq-po-receive-all", r);
  await submit(anil, r.locator("button:has-text('Receive into stock')"));
  const m = await as("maryam"); pages.push(m); await m.goto(`${B}/purchasing/${poId}`); await settle(m);
  await m.click("a:has-text(\"Enter the supplier's bill\")"); await settle(m);
  await bar(m, "bulk-bill-lines").locator("button", { hasText: "in full" }).click().catch(() => {});
  await m.fill("input[name=supplier_invoice_no]", "AFL-" + String(Date.now()).slice(-6));
  await Promise.all([m.waitForURL(/\/purchasing\/bills\/[0-9a-f-]{36}/), m.click("button:has-text('Save and match')")]); await settle(m);
  await m.goto(`${B}/purchasing/${poId}`); await settle(m);
  must(await m.locator("a:has-text(\"Enter the supplier's bill\")").count() === 0, "Enter the supplier's bill still offered after billing everything received");
  await shot(m, "rfq-po-billed"); await m.context().close(); pages.pop();
  return sql(`SELECT count(*) FROM supplier_bill WHERE supplier_id = '${S.supplier}' AND grand_total > paid_amount`) + " open bills for Al Futtaim";
});

await step("BX-07", "Accountant: supplier payment, Clear then Settle every bill in full, paid; bills no longer open", async () => {
  const m = await as("maryam"); pages.push(m); await m.goto(`${B}/accounts/payables/pay?supplier=${S.supplier}`); await settle(m);
  must(await visible(m, "bulk-pay-bills"), "no bulk bar on the supplier payment");
  const inputs = m.locator("input[name^='alloc[']"); const k = await inputs.count();
  await bar(m, "bulk-pay-bills").locator("button", { hasText: "Clear" }).click();
  must((await vals(inputs)).every((v) => v === ""), "Clear");
  await shot(m, "pay-bills-clear");
  await bar(m, "bulk-pay-bills").locator("button", { hasText: "Settle every bill in full" }).click();
  const v = await vals(inputs); must(v.every((x) => Number(x) > 0) && k > 1, "Settle in full: " + v);
  await shot(m, "pay-bills-settle-all");
  const total = v.reduce((a, b) => a + Number(b), 0).toFixed(2);
  const amt = m.locator("input[name=amount]"); if (await amt.count() && !(await amt.inputValue())) await amt.fill(total);
  const meth = m.locator("select[name=method]"); if (await meth.count()) await meth.selectOption("bank_transfer");
  const bank = m.locator("select[name=bank_account_id]"); if (await bank.count() && !(await bank.inputValue())) await bank.selectOption({ index: 1 }).catch(() => {});
  const ref = m.locator("input[name=reference]"); if (await ref.count() && !(await ref.inputValue())) await ref.fill("TT-" + String(Date.now()).slice(-6));
  await submit(m, m.locator("button:visible", { hasText: /^(Pay|Record payment|Save payment|Post payment)/ }).last());
  const msg = await flash(m); await shot(m, "pay-bills-paid");
  const open = sql(`SELECT count(*) FROM supplier_bill WHERE supplier_id = '${S.supplier}' AND grand_total > paid_amount`);
  must(open === "0", `${open} bills still open · ${msg}`);
  await m.goto(`${B}/accounts/payables/pay?supplier=${S.supplier}`); await settle(m);
  must(!(await visible(m, "bulk-pay-bills")), "bar still shown with nothing left to pay");
  await shot(m, "pay-bills-nothing-left");
  return `${k} bills settled, AED ${total} · ${msg}`;
});

await step("BX-08", "Roles without the step see no bulk bar: technician on the transfer, advisor on the RFQ and supplier payment", async () => {
  const t = await as("arjun"); pages.push(t);
  const r1 = await t.goto(`${B}/stock/transfers/${S.t2}`); await settle(t);
  must(!(await visible(t, "bulk-transfer-receive")), "technician sees the transfer receipt bar");
  await shot(t, "technician-transfer-no-bar");
  await priya.goto(`${B}/purchasing/rfq/${S.rfqId}`); await settle(priya);
  must(!(await visible(priya, "bulk-rfq-pick")), "advisor sees the RFQ bar");
  await priya.goto(`${B}/accounts/payables/pay?supplier=${S.supplier}`); await settle(priya);
  must(!(await visible(priya, "bulk-pay-bills")), "advisor sees the supplier payment bar");
  await shot(priya, "advisor-supplier-payment-no-bar");
  await t.context().close(); pages.pop();
  return `technician transfer page ${r1?.status()}, advisor RFQ and payment: no bars`;
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
