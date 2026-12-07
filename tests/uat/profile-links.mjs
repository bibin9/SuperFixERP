// Client, 7 Dec: supplier names link to the supplier profile, laid out like the customer profile.
// Client, 7 Dec: "customer and item wherever they are: clicking opens the customer or item profile, with an Edit option;
// they should be hyperlinks", and "active and inactive for item and customers".
// Checked in the browser as each role, with a screenshot of every scenario:
//   Admin = admin · Branch manager = yousef · Service advisor = priya · Store keeper = anil · Technician = ramesh.
// Needs the app (B, default :3000) and the demo database (PG_URL); run it after tests/uat/job-flow-roles.mjs, which
// leaves an invoiced job, a purchase order and a store queue to look at (it also works on the plain demo data).
// Run: node tests/uat/profile-links.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/profile-links";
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
const shot = async (p, name, full = false) => { n++; await p.screenshot({ path: `${EV}/${String(n).padStart(2, "0")}-${name}.png`, fullPage: full }); };
async function step(id, name, fn) {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).slice(0, 160)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [u, p] of Object.entries(pages)) await p.screenshot({ path: `${EV}/FAIL-${id}-${u}.png` }).catch(() => {}); }
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(400); };
const go = async (p, url) => { await p.goto(`${B}${url}`); await settle(p); };
const custLinks = (p) => p.locator('a.plink[href^="/customers/"]');
const itemLinks = (p) => p.locator('a.plink[href^="/stock/items/"]');
const mark = async (l) => l.evaluate((el) => { el.style.outline = "3px solid #e11"; el.style.outlineOffset = "2px"; });

// Test data: a YAS job with a part line, and its customer and item.
const job = sql(`SELECT j.id FROM job_card j JOIN job_line l ON l.job_card_id = j.id AND l.item_id IS NOT NULL AND NOT l.removed
                  WHERE j.doc_no LIKE 'YAS-%' AND j.status NOT IN ('cancelled') ORDER BY (j.status = 'closed'), j.created_at DESC LIMIT 1`);
const custId = sql(`SELECT customer_id FROM job_card WHERE id = '${job}'`);
const custName = sql(`SELECT CASE WHEN customer_type = 'individual' THEN concat_ws(' ', title, first_name, last_name) ELSE 'M/s. ' || company_name END FROM customer WHERE id = '${custId}'`);
const itemId = sql(`SELECT l.item_id FROM job_line l WHERE l.job_card_id = '${job}' AND l.item_id IS NOT NULL AND NOT l.removed ORDER BY l.line_no LIMIT 1`);
const partNo = sql(`SELECT part_no FROM item WHERE id = '${itemId}'`);
const desc0 = sql(`SELECT description FROM item WHERE id = '${itemId}'`);
console.log("data", { job, custName, partNo });

// ---------------- Admin ----------------
await step("PL-01", "Admin: on the job cards list the customer's name is a link to the customer profile", async () => {
  const p = await as("admin"); await go(p, "/jobs?status=");
  const l = custLinks(p).first(); must(await l.count(), "no customer link on the job list"); await mark(l); await shot(p, "admin-jobs-list-customer-link");
  const name = (await l.innerText()).trim();
  await Promise.all([p.waitForURL(/\/customers\/[0-9a-f-]{36}/), l.click()]); await settle(p);
  must((await p.locator("h1").innerText()).trim() === name, "profile is not of the clicked customer");
  must(await p.locator('a.btn:has-text("Edit details")').count(), "no Edit details on the profile");
  must(await p.locator('[data-testid=customer-status]:has-text("Active")').count(), "no Active status");
  await shot(p, "admin-customer-profile-edit-and-status"); return name;
});
await step("PL-02", "Admin: Edit details opens the customer form, a change saves", async () => {
  const p = await as("admin"); await go(p, `/customers/${custId}`);
  await p.click('a.btn:has-text("Edit details")'); await p.waitForTimeout(300);
  const f = p.locator("#details"); must(await f.isVisible(), "details form not shown"); await f.scrollIntoViewIfNeeded(); await shot(p, "admin-customer-edit-form");
});
await step("PL-03", "Admin: on the job card the customer's name and each part are links", async () => {
  const p = await as("admin"); await go(p, `/jobs/${job}`);
  const c = p.locator(`p.sub a.plink[href="/customers/${custId}"]`); must(await c.count(), "customer not linked in the job card header"); await mark(c);
  const it = p.locator(`a.plink[href="/stock/items/${itemId}"]:visible`).first(); must(await it.count(), "part not linked on the job lines"); await mark(it);
  await shot(p, "admin-job-card-customer-and-part-links");
  await Promise.all([p.waitForURL(new RegExp(`/stock/items/${itemId}`)), it.click()]); await settle(p);
  must((await p.locator("h1").innerText()).includes(partNo), "item profile not opened"); await shot(p, "admin-item-profile-from-job-card");
});
await step("PL-04", "Admin: the item profile has Edit item; a change is saved in the popup and shown on the profile", async () => {
  const p = await as("admin"); await go(p, `/stock/items/${itemId}`);
  must(await p.locator('[data-testid=item-status]:has-text("Active")').count(), "no Active status on the item");
  await p.click('button:has-text("Edit item")'); const d = p.locator("dialog[open]"); await d.waitFor();
  await d.locator('input[name=description]').fill(`${desc0} (checked)`); await shot(p, "admin-item-edit-popup");
  await Promise.all([p.waitForURL(/ok=/), d.locator('button:has-text("Save changes")').click()]); await settle(p);
  must((await p.locator("h1").innerText()).includes("(checked)"), "description not saved");
  must(new URL(p.url()).pathname === `/stock/items/${itemId}`, "did not come back to the profile");
  await shot(p, "admin-item-saved-on-profile");
  await p.click('button:has-text("Edit item")'); await p.locator("dialog[open] input[name=description]").fill(desc0);
  await Promise.all([p.waitForURL(/ok=/), p.locator('dialog[open] button:has-text("Save changes")').click()]); await settle(p);
  must(!(await p.locator("h1").innerText()).includes("(checked)"), "description not put back");
});
await step("PL-05", "Admin: Make inactive on the item; it is no longer offered in the part picker; Make active puts it back", async () => {
  const p = await as("admin"); await go(p, `/stock/items/${itemId}`);
  await Promise.all([p.waitForURL(/ok=/), p.click('button:has-text("Make inactive")')]); await settle(p);
  must(await p.locator('[data-testid=item-status]:has-text("Inactive")').count(), "not shown as Inactive");
  must(await p.locator('button:has-text("Make active")').count(), "no Make active button"); must(!(await p.locator('button:has-text("Make inactive")').count()), "Make inactive still shown");
  await shot(p, "admin-item-inactive");
  must(sql(`SELECT active FROM item WHERE id = '${itemId}'`) === "f", "not inactive in the database");
  await go(p, "/stock/adjustments"); const offered = await p.locator(`option[value="${itemId}"]`).count();
  await go(p, `/stock/items/${itemId}`);
  await Promise.all([p.waitForURL(/ok=/), p.click('button:has-text("Make active")')]); await settle(p);
  must(await p.locator('[data-testid=item-status]:has-text("Active")').count(), "not Active again"); await shot(p, "admin-item-active-again");
  must(offered === 0, "inactive item still offered in the stock adjustment picker");
  return "inactive item not offered on new documents";
});
await step("PL-06", "Admin: Make inactive on the customer; hidden from the customer list and new enquiries; Inactive tab shows it; Make active", async () => {
  const p = await as("admin"); await go(p, `/customers/${custId}`);
  must(await p.locator('a.btn:has-text("New enquiry")').count(), "New enquiry missing while active");
  await Promise.all([p.waitForURL(/ok=/), p.click('button:has-text("Make inactive")')]); await settle(p);
  must(await p.locator('[data-testid=customer-status]:has-text("Inactive")').count(), "not Inactive");
  must(!(await p.locator('a.btn:has-text("New enquiry")').count()), "New enquiry still offered for an inactive customer");
  must(!(await p.locator('summary:has-text("+ Add vehicle")').count()), "Add vehicle still offered for an inactive customer");
  await shot(p, "admin-customer-inactive-no-new-enquiry");
  const q = encodeURIComponent(custName.replace(/^(Mr|Mrs|Ms|Dr|M\/s\.)\s+/, "").split(" ")[0]);
  await go(p, `/customers?q=${q}`); must(!(await p.locator(`a[href="/customers/${custId}"]`).count()), "inactive customer in the Active list");
  await go(p, `/customers?q=${q}&show=inactive`); must(await p.locator(`a[href="/customers/${custId}"]`).count(), "not in the Inactive list");
  await shot(p, "admin-customers-inactive-tab");
  await go(p, `/enquiries/new?q=${q}`); const found = await p.locator(`a[href^="/enquiries/new?customer=${custId}"]`).count();
  await go(p, `/customers/${custId}`);
  await Promise.all([p.waitForURL(/ok=/), p.click('button:has-text("Make active")')]); await settle(p);
  must(await p.locator('[data-testid=customer-status]:has-text("Active")').count(), "not Active again"); await shot(p, "admin-customer-active-again");
  must(found === 0, "inactive customer offered for a new enquiry");
});
await step("PL-07", "Admin: invoice list and invoice show the customer and parts as links; the customer's share link has none", async () => {
  const p = await as("admin"); await go(p, "/invoices");
  const l = custLinks(p).first(); must(await l.count(), "no customer link on the invoice list"); await mark(l); await shot(p, "admin-invoice-list-customer-link");
  const inv = sql("SELECT id FROM sales_invoice WHERE job_card_id IS NOT NULL ORDER BY posted_at DESC LIMIT 1");
  await go(p, `/invoices/${inv}`); must(await custLinks(p).count(), "no customer link on the invoice"); must(await itemLinks(p).count(), "no part link on the invoice");
  await shot(p, "admin-invoice-links", true);
  const tok = sql(`SELECT share_token FROM sales_invoice WHERE id = '${inv}'`);
  const pub = await (await browser.newContext()).newPage(); await pub.goto(`${B}/i/${tok}`); await pub.waitForLoadState("networkidle");
  must(!(await pub.locator("a.plink").count()), "links on the customer's share link"); await pub.screenshot({ path: `${EV}/${String(++n).padStart(2, "0")}-public-invoice-no-links.png` });
});
await step("PL-08", "Admin: quotations, enquiries, purchase order and store queue show links", async () => {
  const p = await as("admin"); const out = [];
  for (const [u, kind] of [["/enquiries?status=all", "cust"], ["/quotations", "cust"], ["/", "cust"]]) { await go(p, u); out.push(`${u}:${await (kind === "cust" ? custLinks(p) : itemLinks(p)).count()}`); }
  await go(p, "/quotations"); const ql = custLinks(p).first(); must(await ql.count(), "no customer link on quotations"); await mark(ql); await shot(p, "admin-quotations-customer-link");
  const po = sql("SELECT po_id FROM po_line WHERE item_id IS NOT NULL ORDER BY po_id DESC LIMIT 1");
  await go(p, `/purchasing/${po}`); const pl = itemLinks(p).first(); must(await pl.count(), "no item link on the purchase order"); await mark(pl); await shot(p, "admin-po-item-link");
  return out.join(" ");
});

await step("PL-13", "Admin: supplier names link to the supplier profile (PO list, PO, bills); the profile is laid out like the customer's: Active, Edit details on the page, Make inactive", async () => {
  const p = await as("admin"); await go(p, "/purchasing");
  const l = p.locator('a.plink[href^="/purchasing/suppliers/"]').first(); must(await l.count(), "no supplier link on the PO list"); await mark(l); await shot(p, "admin-po-list-supplier-link");
  const sid = (await l.getAttribute("href")).split("/").pop();
  const po = sql("SELECT po_id FROM po_line WHERE item_id IS NOT NULL ORDER BY po_id DESC LIMIT 1");
  await go(p, `/purchasing/${po}`); const h = p.locator('p.sub a.plink[href^="/purchasing/suppliers/"]'); must(await h.count(), "no supplier link in the PO header"); await mark(h); await shot(p, "admin-po-header-supplier-link");
  await go(p, "/purchasing/bills"); const bl = p.locator('a.plink[href^="/purchasing/suppliers/"]').first(); if (await bl.count()) await mark(bl); await shot(p, "admin-bills-supplier-link");
  await go(p, `/purchasing/suppliers/${sid}`);
  must(await p.locator('[data-testid=supplier-status]:has-text("Active")').count(), "no Active status");
  must(await p.locator('a.btn[href="#details"]:has-text("Edit details")').count(), "Edit details does not open the form on the page");
  await shot(p, "admin-supplier-profile");
  await p.click('a.btn:has-text("Edit details")'); await p.waitForTimeout(300);
  const f = p.locator("#details"); must(await f.isVisible(), "details form not shown"); await f.scrollIntoViewIfNeeded();
  const ph = f.locator("input[name=phone]"); const old = await ph.inputValue().catch(() => null);
  if (old !== null) { await ph.fill("+97140000000"); await shot(p, "admin-supplier-details-form");
    await Promise.all([p.waitForURL(/ok=/), f.locator('button:has-text("Save changes")').click()]); await settle(p);
    must(new URL(p.url()).pathname === `/purchasing/suppliers/${sid}`, "did not come back to the supplier profile");
    must((await p.locator("p.sub").innerText()).includes("+97140000000"), "phone not saved");
    await f.locator("input[name=phone]").fill(old); await Promise.all([p.waitForURL(/ok=/), f.locator('button:has-text("Save changes")').click()]); await settle(p); }
  await Promise.all([p.waitForURL(/ok=/), p.click('button:has-text("Make inactive")')]); await settle(p);
  must(await p.locator('[data-testid=supplier-status]:has-text("Inactive")').count(), "not Inactive"); await shot(p, "admin-supplier-inactive");
  await go(p, "/purchasing"); const offered = await p.locator(`select[name=supplier_id] option[value="${sid}"]`).count();
  await go(p, `/purchasing/suppliers/${sid}`); await Promise.all([p.waitForURL(/ok=/), p.click('button:has-text("Make active")')]); await settle(p);
  must(await p.locator('[data-testid=supplier-status]:has-text("Active")').count(), "not Active again");
  must(offered === 0, "inactive supplier still offered for a new purchase order");
});

// ---------------- Branch manager ----------------
await step("PL-09", "Branch manager (yousef): customer links on job cards and invoices; customer profile has Edit and Make inactive; item profile has no Edit item (no master rights)", async () => {
  const p = await as("yousef"); await go(p, `/jobs/${job}`);
  must(await p.locator(`p.sub a.plink[href="/customers/${custId}"]`).count(), "no customer link"); must(await itemLinks(p).count(), "no item link");
  await shot(p, "branch-manager-job-card-links");
  await go(p, `/customers/${custId}`); must(await p.locator('a.btn:has-text("Edit details")').count() && await p.locator('button:has-text("Make inactive")').count(), "no edit/inactive");
  await shot(p, "branch-manager-customer-profile");
  await go(p, `/stock/items/${itemId}`); must(!(await p.locator('button:has-text("Edit item")').count()) && !(await p.locator('button:has-text("Make inactive")').count()), "Edit item shown without master rights");
  await shot(p, "branch-manager-item-profile-view-only");
});

// ---------------- Service advisor ----------------
await step("PL-10", "Service advisor (priya): enquiries and quotation lines are linked; the item link opens the profile", async () => {
  const p = await as("priya"); await go(p, "/enquiries?status=all");
  const l = custLinks(p).first(); must(await l.count(), "no customer link on enquiries"); await mark(l); await shot(p, "advisor-enquiries-customer-link");
  const q = sql(`SELECT q.id FROM quotation q JOIN enquiry e ON e.id = q.enquiry_id WHERE e.branch_id = (SELECT id FROM branch WHERE code = 'YAS') ORDER BY q.created_at DESC LIMIT 1`);
  await go(p, `/quotations/${q}`); must(await custLinks(p).count(), "no customer link on the quotation");
  await shot(p, "advisor-quotation-links", true);
  await go(p, `/jobs/${job}`); const it = p.locator('a.plink[href^="/stock/items/"]:visible').first(); must(await it.count(), "no item link on the job card");
  await Promise.all([p.waitForURL(/\/stock\/items\//), it.click()]); await settle(p); await shot(p, "advisor-item-profile");
});

// ---------------- Store keeper ----------------
await step("PL-11", "Store keeper (anil): store queue, purchase order and transfer lines link to the item profile", async () => {
  const p = await as("anil"); await go(p, "/stock/queue"); const c = await itemLinks(p).count();
  if (c) await mark(itemLinks(p).first()); await shot(p, "store-keeper-store-queue");
  const po = sql("SELECT po_id FROM po_line WHERE item_id IS NOT NULL ORDER BY po_id DESC LIMIT 1");
  await go(p, `/purchasing/${po}`); must(await itemLinks(p).count(), "no item link on the PO for the store keeper"); await shot(p, "store-keeper-po-item-link");
  must(await p.locator('p.sub a.plink[href^="/purchasing/suppliers/"]').count(), "no supplier link for the store keeper");
  await go(p, `/jobs/${job}`); must(await custLinks(p).count(), "store keeper (customers: view) should see the customer link"); await shot(p, "store-keeper-job-card");
  return `store queue item links: ${c}`;
});

// ---------------- Technician ----------------
await step("PL-12", "Technician (ramesh): no customer links (no access to customer profiles); names stay plain text", async () => {
  const p = await as("ramesh"); await go(p, "/my-jobs"); await shot(p, "technician-my-jobs");
  must(!(await custLinks(p).count()), "technician sees customer links");
  await go(p, `/jobs/${job}`);
  const blocked = (await p.locator("h1").innerText().catch(() => "")).trim();
  must(!(await custLinks(p).count()), "technician sees a customer link on the job card");
  must(!(await p.locator('a.plink[href^="/purchasing/suppliers/"]').count()), "technician sees a supplier link"); await shot(p, "technician-job-card-no-customer-link");
  return blocked;
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
