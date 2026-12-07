// Client, 7 Dec: "wherever a customer, item or supplier shows, it should be a link to its profile". This visits every
// screen of the app (lists, detail pages with real records, reports) as Admin and lists each place where a
// customer name, a part number, a supplier name or a document number (job card, quotation, enquiry, invoice,
// purchase order) is shown as plain text instead of a link. Needs the app (B, default :3000) and the demo database
// (PG_URL), best after tests/uat/job-flow-roles.mjs so every kind of document exists.
// Run: node tests/uat/link-audit.mjs [report file]   (exit code 1 when anything is found)
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.B || "http://localhost:3000", PW = "Superfix@2026", OUT = process.argv[2] || "uat-evidence/link-audit.txt";
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const rows = (q) => execFileSync("psql", [DB, "-tAF", "\t", "-c", q]).toString().trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
const ids = (q, n = 3) => rows(`${q} LIMIT ${n}`).map((r) => r[0]);

// What to look for. Names shorter than 5 characters are left out (too many false hits).
const terms = [];
for (const [n, k] of rows(`SELECT DISTINCT x, 'customer' FROM (
    SELECT CASE WHEN customer_type = 'individual' THEN concat_ws(' ', title, first_name, last_name) ELSE 'M/s. ' || company_name END x FROM customer WHERE NOT is_walk_in
    UNION SELECT coalesce(company_name, concat_ws(' ', first_name, last_name)) FROM customer WHERE NOT is_walk_in) y WHERE length(x) >= 5`)) terms.push({ t: n, k });
for (const [n] of rows("SELECT DISTINCT part_no FROM item WHERE length(part_no) >= 5")) terms.push({ t: n, k: "item" });
for (const [n] of rows("SELECT DISTINCT name_en FROM supplier WHERE length(name_en) >= 5")) terms.push({ t: n, k: "supplier" });
for (const [n, k] of rows(`SELECT doc_no, 'job card' FROM job_card UNION ALL SELECT doc_no, 'quotation' FROM quotation UNION ALL SELECT doc_no, 'enquiry' FROM enquiry
    UNION ALL SELECT doc_no, 'invoice' FROM sales_invoice UNION ALL SELECT doc_no, 'purchase order' FROM purchase_order`)) if (n && n.length >= 6) terms.push({ t: n, k });
terms.sort((a, b) => b.t.length - a.t.length);

const R = (p, sql, n) => ids(sql, n).map((id) => p.replace("[id]", id));
const routes = [
  "/", "/?view=today", "/owner", "/approvals", "/search?q=Al", "/customers", "/enquiries?status=all", "/quotations", "/jobs?status=all", "/invoices", "/invoices/combined",
  "/billing/advances", "/billing/cheques?status=", "/billing/counter-sale", "/billing/credit-notes", "/billing/quick", "/billing/trade?show=all", "/billing/cash", "/bookings", "/complaints", "/feedback",
  "/workshop", "/workshop/keys", "/workshop/runs", "/workshop/time", "/my-jobs",
  "/stock", "/stock/adjustments", "/stock/planning", "/stock/queue", "/stock/reorder", "/stock/transfers", "/stock/tyres", "/stock/ledger",
  "/purchasing", "/purchasing/bills", "/purchasing/claims", "/purchasing/direct", "/purchasing/petty-cash", "/purchasing/rfq",
  "/accounts/receivables", "/accounts/payables", "/accounts/payables/payments", "/accounts/vouchers", "/accounts/day-book", "/accounts/allocation",
  ...R("/customers/[id]", "SELECT customer_id FROM job_card ORDER BY created_at DESC"),
  ...R("/vehicles/[id]", "SELECT vehicle_id FROM job_card ORDER BY created_at DESC", 2),
  ...R("/enquiries/[id]", "SELECT id FROM enquiry ORDER BY created_at DESC"),
  ...R("/quotations/[id]", "SELECT id FROM quotation ORDER BY created_at DESC"),
  ...R("/jobs/[id]", "SELECT id FROM job_card ORDER BY created_at DESC", 4),
  ...R("/jobs/[id]/invoice", "SELECT id FROM job_card WHERE status IN ('ready','in_progress') ORDER BY created_at DESC", 2),
  ...R("/invoices/[id]", "SELECT id FROM sales_invoice ORDER BY posted_at DESC"),
  ...R("/invoices/[id]/credit-note", "SELECT id FROM sales_invoice ORDER BY posted_at DESC", 1),
  ...R("/billing/credit-notes/[id]", "SELECT id FROM credit_note ORDER BY created_at DESC", 2),
  ...R("/billing/trade/[id]", "SELECT id FROM sales_order ORDER BY created_at DESC", 2),
  ...R("/complaints/[id]", "SELECT id FROM complaint_case ORDER BY opened_at DESC", 2),
  ...R("/purchasing/[id]", "SELECT id FROM purchase_order ORDER BY created_at DESC", 4),
  ...R("/purchasing/bills/[id]", "SELECT id FROM supplier_bill ORDER BY created_at DESC", 2),
  ...R("/purchasing/claims/[id]", "SELECT id FROM supplier_claim ORDER BY created_at DESC", 2),
  ...R("/purchasing/rfq/[id]", "SELECT id FROM rfq ORDER BY created_at DESC", 2),
  ...R("/purchasing/suppliers/[id]", "SELECT supplier_id FROM purchase_order ORDER BY created_at DESC", 2),
  ...R("/stock/items/[id]", "SELECT item_id FROM po_line WHERE item_id IS NOT NULL ORDER BY po_id DESC", 3),
  ...R("/stock/transfers/[id]", "SELECT id FROM transfer ORDER BY created_at DESC", 2),
  ...R("/stock/counts/[id]", "SELECT id FROM stock_count ORDER BY created_at DESC", 1),
  ...R("/accounts/statement?party=customer&id=[id]", "SELECT customer_id FROM sales_invoice ORDER BY posted_at DESC", 1),
  ...R("/accounts/statement?party=supplier&id=[id]", "SELECT supplier_id FROM supplier_bill ORDER BY created_at DESC", 1),
  ...R("/accounts/journal/[id]", "SELECT id FROM journal ORDER BY posted_at DESC", 3),
  ...R("/accounts/vouchers/[id]", "SELECT id FROM voucher ORDER BY created_at DESC", 2),
  ...R("/workshop/keys/[id]", "SELECT id FROM key_drop ORDER BY created_at DESC", 1),
  ...[...fs.readFileSync(new URL("../../lib/services/reports.ts", import.meta.url), "utf8").matchAll(/^\s*\{?\s*code: "([a-z_0-9]+)"/gm)].map((m) => `/reports/run/${m[1]}`),
];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); p.setDefaultTimeout(20000);
p.on("dialog", (d) => d.accept());
await p.goto(`${B}/login`); await p.fill("input[name=username]", process.env.AUDIT_USER || "admin"); await p.fill("input[name=password]", PW);
await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]);

const found = []; const errors = []; const hrefs = new Set();
for (const url of [...new Set(routes)]) {
  try {
    const r = await p.goto(`${B}${url}`); await p.waitForLoadState("networkidle");
    if (!r || r.status() >= 400) { errors.push(`${url}: HTTP ${r?.status()}`); continue; }
    const own = (await p.locator("h1").first().innerText().catch(() => "")).trim();
    const hits = await p.evaluate(({ terms, own }) => {
      const out = [];
      const skip = (el) => el.closest("a, option, select, textarea, script, style, button, summary, input, label, nav, header.top, .topbar, [data-nolink], .sidebar, h1, title, .vh");
      const w = document.createTreeWalker(document.querySelector("main") ?? document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const s = n.nodeValue; if (!s || s.trim().length < 5) continue;
        const el = n.parentElement; if (!el || skip(el)) continue;
        const hidden = !el.closest("dialog") && el.offsetParent === null && getComputedStyle(el).position !== "fixed";
        // The page's own document number (its heading) and a popup's own title name the page itself: not a missing link.
        if (el.closest("dialog > .popup-head, dialog h2, dialog h3, .popup-title")) continue;
        // A printed document's own number in its print header names the page itself too.
        if (el.closest(".printhead")) continue;
        // A brand (e.g. "Bosch") can share its name with a supplier; it is not the supplier.
        const td = el.closest("td"); const th = td && td.closest("table")?.querySelectorAll("thead th")[td.cellIndex];
        if (th && /^brand$/i.test(th.textContent.trim().replace(/[▲▼↕]/g, "").trim())) continue;
        const where = []; for (let x = el; x && x !== document.body && where.length < 4; x = x.parentElement) where.push(x.id ? `#${x.id}` : x.tagName.toLowerCase() + (x.className && typeof x.className === "string" ? "." + x.className.split(" ")[0] : ""));
        for (const { t, k } of terms) if (s.includes(t) && !(own.endsWith(t))) { out.push({ k, t, ctx: s.trim().slice(0, 120), dialog: !!el.closest("dialog"), hidden, where: where.reverse().join(" > ") }); break; }
      }
      return out;
    }, { terms, own });
    for (const h of hits) found.push({ url, ...h });
    for (const h of await p.$$eval("main a.plink[href]", (as) => as.map((a) => a.getAttribute("href")))) hrefs.add(h.split("#")[0]);
  } catch (e) { errors.push(`${url}: ${String(e.message).split("\n")[0]}`); }
}
// Every profile or document link shown must open (no missing page, no "not allowed").
const broken = [];
for (const h of hrefs) {
  const r = await p.request.get(`${B}${h}`, { maxRedirects: 0 }).catch((e) => ({ status: () => String(e.message).slice(0, 60) }));
  if (typeof r.status() !== "number" || r.status() >= 400) broken.push(`${h}: ${r.status()}`);
}
await browser.close();
const lines = [`Link audit, ${new Date().toISOString()} · ${routes.length} screens visited`, `${found.length} plain-text names or numbers found`, ""];
const byUrl = {};
for (const f of found) (byUrl[f.url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "[id]")] ??= []).push(f);
for (const [u, fs_] of Object.entries(byUrl)) { lines.push(`== ${u}`); for (const f of [...new Map(fs_.map((x) => [x.k + x.ctx, x])).values()]) lines.push(`  ${f.k}${f.dialog ? " (in popup)" : ""}${f.hidden ? " (folded)" : ""}: ${f.t}   «${f.ctx}»   [${f.where}]`); }
lines.push("", `${hrefs.size} different links checked, ${broken.length} did not open`, ...broken.map((b) => `  ${b}`));
if (errors.length) lines.push("", "Screens that did not open:", ...errors.map((e) => `  ${e}`));
fs.mkdirSync(OUT.replace(/\/[^/]*$/, "") || ".", { recursive: true }); fs.writeFileSync(OUT, lines.join("\n") + "\n");
console.log(lines.slice(0, 2).join("\n")); console.log(`${hrefs.size} links checked, ${broken.length} broken, ${errors.length} screens failed`); console.log(`report: ${OUT}`);
process.exit(found.length || broken.length || errors.length ? 1 : 0);
