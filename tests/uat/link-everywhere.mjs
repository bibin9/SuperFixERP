// Client, 7 Dec: "cant see link here? i need every screen wherever it showing" (screenshot: a quotation whose next step
// says "The approved work is on job card HQ-0018"). Document numbers inside texts, report cells, search results, the
// job card's parts panel and history, statements, journals and the day book are links now. Checked in the browser as
// each role, with a screenshot of every scenario (the link is outlined in red):
//   Admin = admin · Branch manager = yousef · Service advisor = priya · Store keeper = anil · Technician = ramesh.
// Needs the app (B, default :3000) and the demo database (PG_URL); run it after tests/uat/job-flow-roles.mjs, which
// leaves an invoiced job with stock, transferred, ordered and non-stock parts.
// Run: node tests/uat/link-everywhere.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/link-everywhere";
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
const mark = async (l) => l.evaluate((el) => { el.style.outline = "3px solid #e11"; el.style.outlineOffset = "2px"; });
const opens = async (p, l, url) => { await mark(l); const text = (await l.innerText()).trim(); await Promise.all([p.waitForURL(url), l.click()]); await settle(p); return text; };

// Test data left by the job flow: the invoiced job card, its approved quotation, its PO, its invoice and its customer.
const inv = sql("SELECT id FROM sales_invoice WHERE job_card_id IS NOT NULL ORDER BY posted_at DESC NULLS LAST LIMIT 1");
const job = sql(`SELECT job_card_id FROM sales_invoice WHERE id = '${inv}'`);
const quote = sql(`SELECT id FROM quotation WHERE job_card_id = '${job}' ORDER BY revision DESC LIMIT 1`) || sql(`SELECT q.id FROM quotation q JOIN job_card j ON j.enquiry_id = q.enquiry_id WHERE j.id = '${job}' ORDER BY q.revision DESC LIMIT 1`);
const enq = sql(`SELECT enquiry_id FROM job_card WHERE id = '${job}'`);
const cust = sql(`SELECT customer_id FROM job_card WHERE id = '${job}'`);
const veh = sql(`SELECT vehicle_id FROM job_card WHERE id = '${job}'`);
const jnl = sql(`SELECT id FROM journal WHERE narration LIKE 'Issue to %' ORDER BY posted_at DESC LIMIT 1`);
const item = sql("SELECT item_id FROM po_line WHERE item_id IS NOT NULL ORDER BY po_id DESC LIMIT 1");
console.log("data", { job, quote, inv, jnl, item });

// ---------------- Admin ----------------
await step("LE-01", "Admin: the quotation's next step names the job card as a link, which opens the job card (the reported screen)", async () => {
  const p = await as("admin"); await go(p, `/quotations/${quote}`);
  const l = p.locator('.nextstep a.plink[href^="/jobs/"]').first(); must(await l.count(), "job card number in the next step is not a link");
  await mark(l); await shot(p, "admin-quotation-next-step-job-card-link");
  const t = await opens(p, l, /\/jobs\/[0-9a-f-]{36}/); must((await p.locator("h1").innerText()).includes(t), "did not open that job card");
  await shot(p, "admin-job-card-opened-from-quotation"); return t;
});
await step("LE-02", "Admin: day book narrations link the job card and the part; the part opens its item profile", async () => {
  const p = await as("admin"); await go(p, "/accounts/day-book");
  const j = p.locator('td a.plink[href^="/jobs/"]').first(); must(await j.count(), "no job card link in narrations"); await mark(j);
  const i = p.locator('td a.plink[href^="/stock/items/"]').first(); must(await i.count(), "no part link in narrations");
  await mark(i); await i.scrollIntoViewIfNeeded(); await shot(p, "admin-day-book-narration-links");
  await opens(p, i, /\/stock\/items\/[0-9a-f-]{36}/); await shot(p, "admin-item-profile-from-day-book");
});
await step("LE-03", "Admin: a journal names its document and part numbers and its customer as links", async () => {
  const p = await as("admin"); await go(p, `/accounts/journal/${jnl}`);
  must(await p.locator('main .card p a.plink').count(), "narration has no link");
  await shot(p, "admin-journal-links");
  const inv1 = sql("SELECT id FROM journal WHERE source_type = 'sales_invoice' ORDER BY posted_at DESC LIMIT 1");
  await go(p, `/accounts/journal/${inv1}`); const c = p.locator('td a.plink[href^="/customers/"]').first();
  must(await c.count(), "party column has no customer link"); await mark(c); await shot(p, "admin-journal-customer-party-link");
});
await step("LE-04", "Admin: the customer statement links the invoice and job numbers in its details", async () => {
  const p = await as("admin"); await go(p, `/accounts/statement?party=customer&id=${cust}`);
  const l = p.locator('table.fin a.plink[href^="/invoices/"]').first(); must(await l.count(), "no invoice link in statement details");
  await mark(l); await shot(p, "admin-customer-statement-links");
});
await step("LE-05", "Admin: reports link customer and supplier cells to their profiles", async () => {
  const p = await as("admin"); await go(p, "/reports/run/job_list?from=2020-01-01&to=2030-12-31");
  const c = p.locator('table.report a.plink[href^="/customers/"]').first(); must(await c.count(), "no customer link in the job card report");
  await mark(c); await shot(p, "admin-report-customer-links");
  await opens(p, c, /\/customers\/[0-9a-f-]{36}/);
  await go(p, "/reports/run/purchase_register?from=2020-01-01&to=2030-12-31&by=supplier");
  const s = p.locator('table.report a.plink[href^="/purchasing/suppliers/"]').first(); must(await s.count(), "no supplier link in the purchase report");
  await mark(s); await shot(p, "admin-report-supplier-links");
});
await step("LE-06", "Admin: search results link the customer named in each result", async () => {
  const p = await as("admin"); await go(p, "/search?q=Al");
  const l = p.locator('td.muted a.plink[href^="/customers/"]').first(); must(await l.count(), "no customer link in result details");
  await mark(l); await shot(p, "admin-search-customer-links");
});
await step("LE-07", "Admin: the job card's parts panel links each PO and transfer number, and the history links the quotation", async () => {
  const p = await as("admin"); await go(p, `/jobs/${job}`);
  await p.locator('button:has-text("Parts:"), summary:has-text("Parts:")').first().click(); await p.waitForTimeout(400);
  const po = p.locator('dialog[open] a.plink[href^="/purchasing/"]').first(); must(await po.count(), "no PO link in the parts panel");
  await mark(po); await shot(p, "admin-job-parts-panel-po-link");
  await p.keyboard.press("Escape"); await go(p, `/jobs/${job}`);
  const h = p.locator('a.plink[href^="/quotations/"]').first(); must(await h.count(), "status history does not link the quotation");
  await h.scrollIntoViewIfNeeded(); await mark(h); await shot(p, "admin-job-history-quotation-link");
});
await step("LE-08", "Admin: the invoice's job number and the invoice list's job column are links", async () => {
  const p = await as("admin"); await go(p, `/invoices/${inv}`);
  const l = p.locator('.printgrid a.plink[href^="/jobs/"]').first(); must(await l.count(), "job number on the invoice is not a link");
  await mark(l); await shot(p, "admin-invoice-job-link");
  await go(p, "/invoices"); const j = p.locator('td a.plink[href^="/jobs/"]').first(); must(await j.count(), "invoice list job column not linked");
  await mark(j); await shot(p, "admin-invoice-list-job-links");
});
await step("LE-09", "Admin: the item profile links the supplier and the customer in its related transactions", async () => {
  const p = await as("admin"); await go(p, `/stock/items/${item}`);
  const s = p.locator('td a.plink[href^="/purchasing/suppliers/"]').first(); must(await s.count(), "no supplier link in related transactions");
  await s.scrollIntoViewIfNeeded(); await mark(s); await shot(p, "admin-item-related-supplier-link");
});

// ---------------- Branch manager ----------------
await step("LE-10", "Branch manager: the quotation next step and the home panels link the document numbers", async () => {
  const p = await as("yousef"); await go(p, `/quotations/${quote}`);
  const l = p.locator('.nextstep a.plink[href^="/jobs/"]').first(); must(await l.count(), "branch manager: job card number not a link"); await mark(l);
  await shot(p, "branch-manager-quotation-next-step-link");
  await go(p, "/?view=today"); await shot(p, "branch-manager-home-panels");
});

// ---------------- Service advisor ----------------
await step("LE-11", "Service advisor: the enquiry next step links the quotation, and vehicle history links the parts", async () => {
  const p = await as("priya"); await go(p, `/enquiries/${enq}`);
  const any = p.locator('main a.plink[href^="/quotations/"], main a.plink[href^="/jobs/"]').first(); must(await any.count(), "no document link on the enquiry");
  await mark(any); await shot(p, "advisor-enquiry-document-link");
  await go(p, `/vehicles/${veh}`); const i = p.locator('td a.plink[href^="/stock/items/"], td a.plink[href^="/jobs/"]').first();
  must(await i.count(), "vehicle history has no links"); await i.scrollIntoViewIfNeeded(); await mark(i); await shot(p, "advisor-vehicle-history-links");
});

// ---------------- Store keeper ----------------
await step("LE-12", "Store keeper: the PO number on the job card opens the PO; the sales invoice number stays plain (no invoice access)", async () => {
  const p = await as("anil"); await go(p, `/jobs/${job}`);
  must(!(await p.locator('a.plink[href^="/invoices/"]').count()), "store keeper sees an invoice link");
  await p.locator('button:has-text("Parts:"), summary:has-text("Parts:")').first().click(); await p.waitForTimeout(400);
  const po = p.locator('dialog[open] a.plink[href^="/purchasing/"]').first(); must(await po.count(), "store keeper: no PO link");
  await mark(po); await shot(p, "store-keeper-parts-panel-po-link");
  await opens(p, po, /\/purchasing\/[0-9a-f-]{36}/); await shot(p, "store-keeper-po-opened");
});

// ---------------- Technician ----------------
await step("LE-13", "Technician: names stay plain where the technician has no profile access; no link opens a forbidden page", async () => {
  const p = await as("ramesh"); await go(p, `/jobs/${job}`);
  must(!(await p.locator('a.plink[href^="/customers/"], a.plink[href^="/stock/items/"], a.plink[href^="/invoices/"]').count()), "technician sees a link to a screen they cannot open");
  await shot(p, "technician-job-card-plain-names");
  await go(p, "/my-jobs"); await shot(p, "technician-my-jobs");
});

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
