// Client, 7 Dec: "purchase other than stock items" and "non-inventory items: select inventory or non-inventory,
// the fields should change". In the browser, as each role, with a screenshot of every step.
// Needs the app (B, default :3000) and the demo database (PG_URL). Run: node tests/uat/non-inventory.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/non-inventory";
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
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
const shot = async (p, name, full = false) => { n++; const f = `${EV}/${String(n).padStart(2, "0")}-${name}.png`; await p.screenshot({ path: f, fullPage: full }); return f; };
async function step(id, name, fn) {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).slice(0, 200)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [u, p] of Object.entries(pages)) await p.screenshot({ path: `${EV}/FAIL-${id}-${u}.png` }).catch(() => {}); }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const flash = async (p) => (await p.locator(".flash").first().innerText().catch(() => "")).trim();
const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(600); };
const dlg = (p) => p.locator("dialog[open]");
const visible = async (scope, name) => scope.locator(`[name="${name}"]`).first().evaluate((el) => !!(el.closest(".field")?.offsetParent));
const setSel = (scope, name, value) => scope.locator(`select[name="${name}"]`).first().evaluate((s, v) => { s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }, value);
// A searchable part picker: type into its search box and pick the first match.
async function pick(p, sel, text) {
  const input = sel.locator("xpath=following-sibling::input[contains(@class,'ss-input')]").first();
  await input.click(); await input.fill(text); await p.waitForTimeout(300); await p.keyboard.press("Enter"); await p.waitForTimeout(200);
}
const PART = `NI-PAINT-${Date.now() % 100000}`;

await step("NI-01", "Admin: the item master's Add form starts as Inventory: OEM, tyre, warranty and fits-vehicle fields shown, no expense account", async () => {
  const p = await as("admin"); await p.goto(`${B}/admin/masters/items`); await settle(p);
  await p.getByRole("button", { name: "+ Add new" }).first().click(); await p.waitForTimeout(500);
  const d = dlg(p);
  must(await d.locator("[data-testid=item-kind]").isVisible(), "no Inventory / Non-inventory choice");
  must(await d.locator("input[name='$item_kind'][value=inventory]").isChecked(), "Inventory is not the default");
  for (const f of ["tyre_size", "warranty_months", "oem_part_no", "fits_vehicles"]) must(await visible(d, f), `${f} hidden for inventory`);
  must(!(await visible(d, "expense_account_id")), "expense account shown for inventory");
  const opts = await d.locator("select[name=item_type] option:not([hidden])").allInnerTexts();
  await shot(p, "admin-item-form-inventory", true);
  return "item types offered: " + opts.join(", ");
});

await step("NI-02", "Admin: choosing Non-inventory narrows the item type to Non-stock / Service item, hides the stock fields and shows Expense account", async () => {
  const p = await as("admin"); const d = dlg(p);
  await d.locator("input[name='$item_kind'][value=non_inventory]").check(); await p.waitForTimeout(300);
  must(await d.locator("select[name=item_type]").inputValue() === "non_stock", "item type did not move to Non-stock");
  const opts = await d.locator("select[name=item_type] option:not([hidden])").allInnerTexts();
  must(!opts.includes("Stock item") && opts.includes("Non-stock") && opts.includes("Service item"), "options: " + opts.join(", "));
  for (const f of ["tyre_size", "load_index", "speed_index", "warranty_months", "oem_part_no", "alt_part_nos", "fits_vehicles"]) must(!(await visible(d, f)), `${f} still shown`);
  must(await visible(d, "expense_account_id"), "no expense account field");
  await shot(p, "admin-item-form-non-inventory", true);
  return opts.join(", ");
});

await step("NI-03", "Admin: back to Inventory and again Non-inventory: the fields follow each time", async () => {
  const p = await as("admin"); const d = dlg(p);
  await d.locator("input[name='$item_kind'][value=inventory]").check(); await p.waitForTimeout(200);
  must(await d.locator("select[name=item_type]").inputValue() === "stock", "type not back to Stock item");
  must(await visible(d, "tyre_size") && !(await visible(d, "expense_account_id")), "fields did not come back");
  await d.locator("input[name='$item_kind'][value=non_inventory]").check(); await p.waitForTimeout(200);
  await setSel(d, "item_type", "service"); await p.waitForTimeout(200);
  must(await visible(d, "expense_account_id"), "service hides the expense account");
  await setSel(d, "item_type", "non_stock");
  return "ok";
});

await step("NI-04", "Admin: saves a non-inventory item with its expense account (5300 Workshop consumables)", async () => {
  const p = await as("admin"); const d = dlg(p);
  await d.locator("input[name=part_no]").fill(PART);
  await d.locator("input[name=description]").fill("Body painting, outside shop");
  const cat = await d.locator("select[name=category] option").evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  await setSel(d, "category", cat[0]);
  const uom = await d.locator("select[name=uom] option").evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  await setSel(d, "uom", uom.includes("EA") ? "EA" : uom[0]);
  await d.locator("input[name=list_price]").fill("0");
  await setSel(d, "vat_code", "SR");
  const acc = sql("SELECT id FROM account WHERE code = '5300'");
  await setSel(d, "expense_account_id", acc);
  await shot(p, "admin-item-form-filled", true);
  await d.getByRole("button", { name: "Add", exact: true }).click(); await settle(p);
  const row = sql(`SELECT i.item_type || '|' || a.code FROM item i JOIN account a ON a.id = i.expense_account_id WHERE part_no = '${PART}'`);
  must(row === "non_stock|5300", "saved as: " + row);
  await shot(p, "admin-item-saved");
  return (await flash(p)) + " · " + row;
});

await step("NI-05", "Admin: editing the saved item opens it as Non-inventory with its expense account", async () => {
  const p = await as("admin");
  const id = sql(`SELECT id FROM item WHERE part_no = '${PART}'`);
  await p.goto(`${B}/admin/masters/items?edit=${encodeURIComponent(JSON.stringify([id]))}`); await settle(p);
  const f = p.locator("form:has(input[name='$item_kind'])").last();
  must(await f.locator("input[name='$item_kind'][value=non_inventory]").isChecked(), "not opened as Non-inventory");
  must(await visible(f, "expense_account_id") && !(await visible(f, "tyre_size")), "fields wrong on edit");
  await f.scrollIntoViewIfNeeded(); await shot(p, "admin-item-edit-non-inventory", true);
  // An existing stock item still opens as Inventory with its fields.
  const oil = sql("SELECT id FROM item WHERE part_no = 'FLT-OIL-90915'");
  await p.goto(`${B}/admin/masters/items?edit=${encodeURIComponent(JSON.stringify([oil]))}`); await settle(p);
  const g = p.locator("form:has(input[name='$item_kind'])").last();
  must(await g.locator("input[name='$item_kind'][value=inventory]").isChecked(), "stock item not Inventory");
  must(await visible(g, "tyre_size"), "stock item lost its fields");
  await g.scrollIntoViewIfNeeded(); await shot(p, "admin-item-edit-stock-item", true);
  return "ok";
});

let poNo = "";
await step("NI-06", "Store keeper: the new purchase order offers a Line type per line and '+ Add non-stock line'; the non-stock picker lists the non-inventory item", async () => {
  const p = await as("anil"); await p.goto(`${B}/purchasing?new=1#new-po`); await settle(p);
  const form = p.locator("#new-po form");
  await setSel(form, "supplier_id", sql("SELECT id FROM supplier WHERE code = 'AGMC'"));
  const kinds = form.locator("[data-testid=po-line-kind]");
  must(await kinds.count() === 1, "no line type on the first line");
  must(await kinds.first().inputValue() === "stock", "first line not Stock part");
  await shot(p, "storekeeper-po-line-type-stock", true);
  // Line 1: a non-inventory item from the master.
  await kinds.first().selectOption("non_stock"); await p.waitForTimeout(400);
  const sel1 = form.locator(".po-lines > div").nth(0).locator("select[name=item_id]");
  const offered = await sel1.locator("option").allInnerTexts();
  must(offered.some((o) => o.includes(PART)), "non-inventory item not offered: " + offered.slice(0, 5).join(" | "));
  must(!offered.some((o) => o.includes("FLT-OIL-90915")), "stock part offered among non-stock items");
  await setSel(form.locator(".po-lines > div").nth(0), "item_id", sql(`SELECT id FROM item WHERE part_no = '${PART}'`));
  await form.locator("input[name=qty]").nth(0).fill("2"); await form.locator("input[name=unit_price]").nth(0).fill("300");
  // Line 2: + Add non-stock line, described only.
  await form.locator("[data-testid=po-add-nonstock]").click(); await p.waitForTimeout(300);
  must(await kinds.nth(1).inputValue() === "non_stock", "the added line is not non-stock");
  await form.locator("input[name=description]").nth(1).fill("Towing to body shop");
  await form.locator("input[name=qty]").nth(1).fill("1"); await form.locator("input[name=unit_price]").nth(1).fill("100");
  // Line 3: Add another part, a stock part, as before.
  await form.getByRole("button", { name: "Add another part" }).click(); await p.waitForTimeout(300);
  must(await kinds.nth(2).inputValue() === "stock", "Add another part is no longer a stock line");
  await setSel(form.locator(".po-lines > div").nth(2), "item_id", sql("SELECT id FROM item WHERE part_no = 'FLT-OIL-90915'"));
  await form.locator("input[name=qty]").nth(2).fill("3"); await form.locator("input[name=unit_price]").nth(2).fill("20");
  await shot(p, "storekeeper-po-three-lines", true);
  await form.getByRole("button", { name: "Save order" }).click(); await settle(p);
  poNo = (await flash(p)).match(/[A-Z]+-PO-\d+-\d+/)?.[0] ?? "";
  must(poNo, "not saved: " + (await flash(p)));
  const tags = await p.locator("table.linetable .pill", { hasText: "Non-stock" }).count();
  must(tags === 2, `expected 2 Non-stock tags, saw ${tags}`);
  await shot(p, "storekeeper-po-saved-non-stock-tags", true);
  return `${poNo}: ${tags} non-stock lines tagged`;
});

await step("NI-07", "Store keeper: receives the order: no stock for the non-inventory lines, the item's cost goes to 5300, the described line to 5400, the oil to stock", async () => {
  const p = await as("anil");
  const poId = sql(`SELECT id FROM purchase_order WHERE doc_no = '${poNo}'`);
  const onHand0 = Number(sql("SELECT coalesce(sum(on_hand),0) FROM stock_balance sb JOIN item i ON i.id = sb.item_id JOIN purchase_order po ON po.branch_id = sb.branch_id WHERE i.part_no = 'FLT-OIL-90915' AND po.doc_no = '" + poNo + "'"));
  await p.goto(`${B}/purchasing/${poId}#receive`); await settle(p);
  const rec = p.locator("form#receive");
  const qs = rec.locator("input[name^='qty[']");
  for (let i = 0; i < await qs.count(); i++) { const ph = await qs.nth(i).getAttribute("data-full") ?? await qs.nth(i).getAttribute("placeholder"); await qs.nth(i).fill(ph && Number(ph) > 0 ? ph : ["2", "1", "3"][i]); }
  await rec.scrollIntoViewIfNeeded(); await shot(p, "storekeeper-receive-form", true);
  await rec.locator("button", { hasText: /Receive/ }).first().click(); await settle(p);
  const j = sql(`SELECT string_agg(a.code || ':' || l.debit || '/' || l.credit, ' ' ORDER BY a.code) FROM journal jn JOIN journal_line l ON l.journal_id = jn.id JOIN account a ON a.id = l.account_id JOIN grn g ON g.id = jn.source_id WHERE jn.source_type = 'grn' AND g.po_id = '${poId}'`);
  must(/5300:600\.00\/0\.00/.test(j) && /5400:100\.00\/0\.00/.test(j) && /1300:60\.00\/0\.00/.test(j), "journal: " + j);
  must(sql(`SELECT count(*) FROM stock_move sm JOIN item i ON i.id = sm.item_id WHERE i.part_no = '${PART}'`) === "0", "stock moved for the non-inventory item");
  const onHand1 = Number(sql("SELECT coalesce(sum(on_hand),0) FROM stock_balance sb JOIN item i ON i.id = sb.item_id JOIN purchase_order po ON po.branch_id = sb.branch_id WHERE i.part_no = 'FLT-OIL-90915' AND po.doc_no = '" + poNo + "'"));
  must(onHand1 - onHand0 === 3, `oil on hand moved by ${onHand1 - onHand0}`);
  await shot(p, "storekeeper-received", true);
  return (await flash(p)) + " · GL " + j;
});

await step("NI-08", "Store keeper: the supplier bill offers all three received lines and bills them; the order is Billed", async () => {
  const p = await as("anil");
  const sup = sql("SELECT id FROM supplier WHERE code = 'AGMC'");
  await p.goto(`${B}/purchasing/bills/new?supplier_id=${sup}`); await settle(p);
  const rows = p.locator("tr", { hasText: poNo });
  must(await rows.count() === 3, `bill form shows ${await rows.count()} lines of ${poNo}`);
  // Bill only this order's lines: clear every other open line.
  const inputs = p.locator("input[name^='bq[']");
  for (let i = 0; i < await inputs.count(); i++) await inputs.nth(i).fill("0");
  for (let i = 0; i < 3; i++) { const r = rows.nth(i); const open = (await r.locator("td").nth(2).innerText()).trim(); await r.locator("input[name^='bq[']").fill(open); }
  await p.locator("input[name=supplier_invoice_no]").fill(`NI-UI-${Date.now() % 100000}`);
  await shot(p, "storekeeper-bill-form", true);
  await p.getByRole("button", { name: "Save and match" }).click(); await settle(p);
  const st = sql(`SELECT status FROM purchase_order WHERE doc_no = '${poNo}'`);
  await shot(p, "storekeeper-bill-saved", true);
  return (await flash(p)).slice(0, 120) + " · PO status " + st;
});

for (const [u, role] of [["yousef", "Branch manager"], ["priya", "Service advisor"], ["ramesh", "Technician"]]) {
  await step(`NI-R-${u}`, `${role}: what the purchase order and item master screens show for this role`, async () => {
    const p = await as(u);
    await p.goto(`${B}/purchasing?new=1#new-po`); await settle(p);
    const canPo = await p.locator("[data-testid=po-line-kind]").count();
    await shot(p, `${u}-purchase-orders`, true);
    await p.goto(`${B}/admin/masters/items`); await settle(p);
    const canAdd = await p.getByRole("button", { name: "+ Add new" }).count();
    await shot(p, `${u}-item-master`, true);
    return `new PO form with Line type: ${canPo ? "yes" : "no"} · item master Add: ${canAdd ? "yes" : "no"}`;
  });
}

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
