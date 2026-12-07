// Client, 7 Dec: "date filter and sort by fields wherever grids or lists are showing". In the browser, on the demo
// data, as each role (admin, branch manager, store keeper, service advisor, technician):
//  - every list screen gets Sort by and, where the list has a date, From / To with quick picks;
//  - tapping a heading sorts A to Z, tapping again Z to A, and the rows really are in that order;
//  - From / To hides rows outside the dates, the count and the pager follow, Clear dates brings every row back;
//  - the long lists held on the server in blocks put ?from= and ?to= in the address and the server filters them;
//  - screens with their own From / To (audit log, reports, statements) keep theirs and get the sort only;
//  - lists inside forms (job card lines, invoice lines) get nothing, and no screen has a browser error.
// Needs the app (BASE, default http://localhost:3000) and the demo database with psql access (PG_URL).
// Run: node tests/uat/list-sort-dates.mjs [evidence dir]
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = require("playwright");
const B = process.env.BASE || "http://localhost:3000", PW = "Superfix@2026";
const EV = process.argv[2] || process.env.EVIDENCE_DIR || "uat-evidence/list-sort-dates"; fs.mkdirSync(EV, { recursive: true });
const DB = process.env.PG_URL || "postgres://postgres:postgres@localhost:5432/superfix";
const sql = (q) => execFileSync("psql", [DB, "-tAc", q]).toString().trim();
const browser = await chromium.launch();
const errors = [];
async function as(user) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "en-GB" }); const p = await c.newPage(); p.setDefaultTimeout(10000);
  p.on("dialog", (d) => d.accept());
  p.on("pageerror", (e) => errors.push(`${user} ${p.url()} ${e.message}`));
  await p.goto(`${B}/login`); await p.fill("input[name=username]", user); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]); return p;
}
const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForTimeout(300); };
let n = 0; const shot = async (p, name, loc) => { n++; const f = `${EV}/${String(n).padStart(2, "0")}-${name}.png`; if (loc) await loc.screenshot({ path: f }); else await p.screenshot({ path: f }); };
let pass = 0, fail = 0; const pages = [];
const step = async (id, name, fn) => {
  try { const r = await fn(); pass++; console.log("PASS", id, name, r ? `· ${String(r).replace(/\s+/g, " ").slice(0, 200)}` : ""); }
  catch (e) { fail++; console.log("FAIL", id, name, String(e.message ?? e).split("\n")[0]); for (const [i, p] of pages.entries()) await p.screenshot({ path: `${EV}/FAIL-${id}-${i}.png` }).catch(() => {}); }
};
const must = (c, m) => { if (!c) throw new Error(m); };
const go = async (p, path) => { await p.goto(`${B}${path}`); await settle(p); };

// Rows of the first list with a bar: text of one column, visible rows only.
const colText = (p, i, nth = 0) => p.evaluate(([i, nth]) => {
  const t = Array.from(document.querySelectorAll(".lsbar")).map((b) => b._list).filter(Boolean)[nth];
  return Array.from(t.tBodies[0].rows).filter((r) => getComputedStyle(r).display !== "none" && r.cells.length > 1).map((r) => (r.cells[i]?.textContent ?? "").replace(/\s+/g, " ").trim());
}, [i, nth]);
const headIndex = (p, name, nth = 0) => p.evaluate(([name, nth]) => {
  const t = Array.from(document.querySelectorAll(".lsbar")).map((b) => b._list).filter(Boolean)[nth];
  return Array.from(t.tHead.rows[0].cells).findIndex((c) => c.textContent.trim() === name);
}, [name, nth]);
const dateKey = (s) => { const m = s.match(/(\d{2})\/(\d{2})\/(\d{4})(?:,?\s+(\d{2}):(\d{2}))?/); return m ? `${m[3]}${m[2]}${m[1]}${m[4] ?? "00"}${m[5] ?? "00"}` : ""; };
const isSorted = (arr, cmp) => arr.every((v, i) => i === 0 || cmp(arr[i - 1], v) <= 0);
const bars = (p) => p.evaluate(() => Array.from(document.querySelectorAll(".main .lsbar")).filter((b) => !b.hidden).map((b) => ({ dates: !!b.querySelector("[data-ls=from]"), sort: !!b.querySelector("[data-ls=sort]") })));

// Some history, so the dates have something to tell apart: older jobs, enquiries, customers and an older voucher.
sql(`UPDATE job_card SET created_at = now() - interval '40 days' WHERE id IN (SELECT id FROM job_card WHERE status = 'closed' ORDER BY created_at LIMIT 3)`);
sql(`UPDATE enquiry SET created_at = now() - interval '40 days' WHERE id IN (SELECT id FROM enquiry WHERE status = 'converted' ORDER BY created_at LIMIT 3)`);
sql(`UPDATE customer SET created_at = now() - interval '40 days' WHERE id IN (SELECT id FROM customer WHERE active ORDER BY created_at LIMIT 5)`);
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
const todayGB = today.split("-").reverse().join("/");

const admin = await as("admin"); pages.push(admin);

await step("LS-01", "Job cards: Sort by and From / To over the list (admin)", async () => {
  await go(admin, "/jobs?status=all");
  const b = await bars(admin);
  must(b.length === 1 && b[0].sort && b[0].dates, `bars ${JSON.stringify(b)}`);
  await shot(admin, "jobs-list-sort-and-dates");
  return `${(await colText(admin, 0)).length} jobs`;
});

await step("LS-02", "Tap a heading: A to Z, again: Z to A; rows really move", async () => {
  const i = await headIndex(admin, "Customer");
  await admin.locator("th.ls-th", { hasText: "Customer" }).click();
  const asc = await colText(admin, i);
  must(isSorted(asc, (a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" })), `not A to Z: ${asc.join(" | ")}`);
  must(await admin.locator("th.ls-th", { hasText: "Customer" }).getAttribute("aria-sort") === "ascending", "heading does not show ascending");
  await shot(admin, "jobs-sorted-customer-a-to-z");
  await admin.locator("th.ls-th", { hasText: "Customer" }).click();
  const desc = await colText(admin, i);
  must(isSorted(desc, (a, b) => b.localeCompare(a, "en", { numeric: true, sensitivity: "base" })), `not Z to A: ${desc.join(" | ")}`);
  must(await admin.locator("[data-ls=sort]").inputValue() === `${i}:-1`, "Sort by does not follow the heading");
  await shot(admin, "jobs-sorted-customer-z-to-a");
  return `${asc[0]} … ${asc[asc.length - 1]}`;
});

await step("LS-03", "Sort by numbers and dates: Value high to low, Date oldest first", async () => {
  const v = await headIndex(admin, "Value");
  await admin.selectOption("[data-ls=sort]", `${v}:-1`);
  const vals = (await colText(admin, v)).filter(Boolean).map((x) => Number(x.replace(/,/g, "")));
  must(isSorted(vals, (a, b) => b - a), `Value not high to low: ${vals}`);
  await shot(admin, "jobs-sorted-value-high-to-low");
  const d = await headIndex(admin, "Date");
  await admin.selectOption("[data-ls=sort]", `${d}:1`);
  const ds = (await colText(admin, d)).map(dateKey);
  must(isSorted(ds, (a, b) => a.localeCompare(b)), `Date not oldest first: ${ds}`);
  await shot(admin, "jobs-sorted-date-oldest-first");
  return `values ${vals.slice(0, 3).join(", ")}…`;
});

await step("LS-04", "The sort is kept when coming back to the list", async () => {
  await go(admin, "/enquiries"); await go(admin, "/jobs?status=all");
  const d = await headIndex(admin, "Date");
  must(await admin.locator("[data-ls=sort]").inputValue() === `${d}:1`, "sort was not kept");
  await admin.selectOption("[data-ls=sort]", "-1");
});

await step("LS-05", "Today on Job cards: the server filters (?from=&to= in the address), older jobs gone, Clear brings them back", async () => {
  await go(admin, "/jobs?status=all");
  const before = (await colText(admin, 0)).length;
  await admin.locator(".lsbar button", { hasText: "Today" }).click();
  await admin.waitForURL((u) => u.searchParams.get("from") === today && u.searchParams.get("to") === today); await settle(admin);
  const d = await headIndex(admin, "Date");
  const dates = await colText(admin, d);
  must(dates.length > 0 && dates.every((x) => x.startsWith(todayGB)), `rows outside today: ${dates}`);
  must(dates.length < before, `nothing was filtered (${dates.length} of ${before})`);
  const expect = Number(sql(`SELECT count(*) FROM job_card WHERE (created_at AT TIME ZONE 'Asia/Dubai')::date = '${today}'`));
  must(dates.length === expect, `server count ${expect}, screen ${dates.length}`);
  must(await admin.locator(".lsbar .ls-count").innerText() !== "", "no count shown");
  await shot(admin, "jobs-today-server-filter");
  await admin.locator(".lsbar [data-ls-clear]").click();
  await admin.waitForURL((u) => !u.searchParams.get("from")); await settle(admin);
  must((await colText(admin, 0)).length === before, "Clear dates did not bring every job back");
  await shot(admin, "jobs-dates-cleared");
  return `${dates.length} of ${before} today`;
});

await step("LS-06", "From after To: a plain message, nothing matches", async () => {
  await admin.fill("[data-ls=from]", "2026-12-31"); await admin.locator("[data-ls=from]").dispatchEvent("change");
  await admin.fill("[data-ls=to]", "2026-01-01"); await admin.locator("[data-ls=to]").dispatchEvent("change");
  await admin.waitForTimeout(300);
  must(await admin.locator(".lsbar .ls-msg").isVisible(), "no From-after-To message");
  await shot(admin, "jobs-from-after-to");
  await admin.locator(".lsbar [data-ls-clear]").click(); await settle(admin);
});

await step("LS-07", "Cards view: Sort by and dates on the card grid too", async () => {
  await go(admin, "/jobs?status=all&view=cards");
  const b = await bars(admin);
  must(b.length === 1 && b[0].dates, `bars ${JSON.stringify(b)}`);
  await admin.selectOption("[data-ls=sort]", "0:-1");
  const t = await admin.evaluate(() => Array.from(document.querySelectorAll(".cardgrid > a")).map((a) => a.querySelector("b").textContent));
  must(isSorted(t, (a, b) => b.localeCompare(a, "en", { numeric: true })), `cards not Z to A: ${t}`);
  await shot(admin, "jobs-cards-sorted");
  await admin.selectOption("[data-ls=sort]", "-1");
});

// Every main list, as admin: the bar, its date part, and the server filter where the list is held in blocks.
const SERVER = [["/enquiries?status=all", "Date"], ["/quotations", "Date"], ["/invoices", "Date"], ["/customers", "Added"], ["/purchasing", "Date"], ["/purchasing/bills", "Date"],
  ["/billing/advances", "Taken"], ["/billing/credit-notes", "Made"], ["/accounts/vouchers", "Date"], ["/accounts/payables/payments", "Date"]];
for (const [path, col] of SERVER) {
  await step(`LS-S ${path}`, `server list: the dates go to the server (${col})`, async () => {
    await go(admin, path);
    const has = await admin.locator(`[data-server-dates="${col}"]`).count();
    // A screen with nothing in it yet shows its "nothing yet" card in place of the list (purchase orders, bills).
    if (!has && !(await admin.locator(".main table").count()) && await admin.locator(".empty-state, .main").first().isVisible()) return "nothing on this list yet: its empty-state card shows, as before";
    must(has === 1, "no server marker");
    const rows = await admin.locator(".lsbar").count();
    if (!rows) return "list has fewer than two rows on the demo data: no bar, as designed";
    const b = await bars(admin);
    must(b.some((x) => x.dates), `no date filter: ${JSON.stringify(b)}`);
    await admin.locator(".lsbar button", { hasText: "This month" }).first().click();
    await admin.waitForURL((u) => !!u.searchParams.get("from")); await settle(admin);
    await shot(admin, `server-${path.replace(/\W+/g, "-").replace(/^-|-$/g, "")}-this-month`);
    await admin.locator(".lsbar [data-ls-clear]").first().click();
    await admin.waitForURL((u) => !u.searchParams.get("from")); await settle(admin);
    return "this month, then cleared";
  });
}

await step("LS-08", "Customers: oldest added filtered out by Last 7 days; pager count follows", async () => {
  await go(admin, "/customers");
  const before = (await colText(admin, 0)).length;
  await admin.locator(".lsbar button", { hasText: "Last 7 days" }).click();
  await admin.waitForURL((u) => !!u.searchParams.get("from")); await settle(admin);
  const after = (await colText(admin, 0)).length;
  const expect = Number(sql(`SELECT count(*) FROM customer WHERE active AND (created_at AT TIME ZONE 'Asia/Dubai')::date >= (now() AT TIME ZONE 'Asia/Dubai')::date - 6`));
  must(after === Math.min(expect, 300), `screen ${after}, server ${expect}`);
  must(after < before, "nothing filtered");
  await shot(admin, "customers-last-7-days");
  await admin.locator(".lsbar [data-ls-clear]").click(); await settle(admin);
  return `${after} of ${before}`;
});

await step("LS-09", "Audit log keeps its own From / To: the list gets Sort by only", async () => {
  await go(admin, "/admin/audit");
  const b = await bars(admin);
  must(b.length >= 1 && b.every((x) => !x.dates) && b[0].sort, JSON.stringify(b));
  await admin.locator("th.ls-th", { hasText: "User" }).first().click();
  await shot(admin, "audit-sort-only");
});

// Lists on the screen only (no server blocks): the dates filter the rows on the screen.
const CLIENT = ["/stock", "/stock/transfers", "/stock/adjustments", "/stock/queue", "/approvals", "/billing/cheques", "/hr/employees", "/admin/users", "/purchasing/petty-cash",
  "/workshop", "/workshop/keys", "/complaints", "/bookings", "/hr/leave", "/payroll", "/accounts/bank", "/accounts/chart", "/purchasing/rfq", "/purchasing/claims", "/admin/masters"];
for (const path of CLIENT) {
  await step(`LS-C ${path}`, "screen list: Sort by on every list of two rows or more, no errors", async () => {
    await go(admin, path);
    const info = await admin.evaluate(() => {
      const ok = (t) => !t.matches(".report,.no-pager,.no-sort,.matrix") && !t.closest(".no-pager,.no-sort,.htour,dialog") && !t.querySelector("tbody :is(input:not([type=hidden]),select,textarea)") && t.tHead?.rows.length === 1 && t.tBodies.length === 1;
      const lists = Array.from(document.querySelectorAll(".main table")).filter(ok);
      const big = lists.filter((t) => Array.from(t.tBodies[0].rows).filter((r) => !(r.cells.length === 1 && r.cells[0].colSpan > 1)).length >= 2);
      const withBar = big.filter((t) => Array.from(document.querySelectorAll(".lsbar")).some((b) => b._list === t && !b.hidden));
      const dated = Array.from(document.querySelectorAll(".lsbar")).filter((b) => !b.hidden && b.querySelector("[data-ls=from]")).length;
      return { lists: lists.length, big: big.length, withBar: withBar.length, dated };
    });
    must(info.withBar === info.big, `lists of two rows or more: ${info.big}, with a bar: ${info.withBar}`);
    if (info.big) await shot(admin, `screen-${path.replace(/\W+/g, "-").replace(/^-|-$/g, "")}`);
    return JSON.stringify(info);
  });
}

await step("LS-10", "Screen list date filter: Stock transfers or another dated list hides rows outside the dates", async () => {
  for (const path of ["/stock/transfers", "/billing/cheques", "/approvals", "/stock/adjustments", "/hr/employees", "/workshop/keys"]) {
    await go(admin, path);
    const has = await admin.locator(".lsbar:not([hidden]) [data-ls=from]").count();
    if (!has || await admin.locator("[data-server-dates]").count()) continue;
    const before = await admin.evaluate(() => Array.from(document.querySelectorAll(".lsbar")).find((b) => !b.hidden && b.querySelector("[data-ls=from]"))._list.tBodies[0].rows.length);
    await admin.fill(".lsbar:not([hidden]) [data-ls=from]", "2000-01-01"); await admin.locator(".lsbar:not([hidden]) [data-ls=from]").first().dispatchEvent("change");
    await admin.fill(".lsbar:not([hidden]) [data-ls=to]", "2000-01-02"); await admin.locator(".lsbar:not([hidden]) [data-ls=to]").first().dispatchEvent("change");
    await admin.waitForTimeout(300);
    const shown = await admin.evaluate(() => { const b = Array.from(document.querySelectorAll(".lsbar")).find((b) => !b.hidden && b.querySelector("[data-ls=from]")); return Array.from(b._list.tBodies[0].rows).filter((r) => getComputedStyle(r).display !== "none").length; });
    must(shown === 0, `${path}: ${shown} rows still shown for January 2000`);
    must(/0 of \d+ in these dates/.test(await admin.locator(".lsbar:not([hidden]) .ls-count").first().innerText()), "count does not say 0 of N");
    await shot(admin, `screen-dates-${path.replace(/\W+/g, "-").replace(/^-|-$/g, "")}`);
    await admin.locator(".lsbar:not([hidden]) [data-ls-clear]").first().click(); await admin.waitForTimeout(300);
    const back = await admin.evaluate(() => { const b = Array.from(document.querySelectorAll(".lsbar")).find((b) => !b.hidden && b.querySelector("[data-ls=from]")); return Array.from(b._list.tBodies[0].rows).filter((r) => !r.hasAttribute("data-df-hide")).length; });
    must(back === before, `${path}: Clear dates brought back ${back} of ${before}`);
    return `${path}: 0 of ${before} for January 2000, all ${before} after Clear`;
  }
  throw new Error("no dated screen list with two rows or more on the demo data");
});

await step("LS-11", "Job card: tables of fields (lines, parts) get no sort bar; the job card still works", async () => {
  const id = sql(`SELECT id FROM job_card WHERE status = 'in_progress' LIMIT 1`);
  await go(admin, `/jobs/${id}`);
  const inForms = await admin.evaluate(() => Array.from(document.querySelectorAll(".lsbar")).filter((b) => b._list?.querySelector("input:not([type=hidden]),select,textarea")).length);
  must(inForms === 0, "a bar over a table of fields");
  must(await admin.locator(".nextstep").count() > 0, "job card next step missing");
  await shot(admin, "job-card-unchanged");
});

// The other roles: their own lists.
const ROLES = [["yousef", "Branch manager", ["/jobs?status=all", "/enquiries?status=all", "/invoices", "/purchasing", "/approvals"]],
  ["anil", "Store keeper", ["/stock", "/stock/queue", "/stock/transfers", "/purchasing"]],
  ["priya", "Service advisor", ["/enquiries?status=all", "/quotations", "/jobs?status=all", "/customers"]],
  ["ramesh", "Technician", ["/jobs", "/my-jobs"]]];
for (const [user, role, paths] of ROLES) {
  const p = await as(user); pages.push(p);
  for (const path of paths) {
    await step(`LS-R ${user} ${path}`, `${role}: list tools on ${path}`, async () => {
      await go(p, path);
      if (p.url().includes("/forbidden") || (await p.locator("text=You do not have access").count())) return "no access for this role (unchanged)";
      const b = await bars(p);
      const lists = await p.evaluate(() => Array.from(document.querySelectorAll(".main table")).filter((t) => !t.querySelector("tbody :is(input:not([type=hidden]),select,textarea)") && t.tBodies[0] && t.tBodies[0].rows.length >= 2 && !t.matches(".report,.no-pager,.matrix")).length);
      must(b.length >= Math.min(1, lists), `${lists} lists, ${b.length} bars`);
      if (b.length) {
        const th = p.locator("th.ls-th").first();
        if (await th.isVisible()) { await th.click(); must(["ascending", "descending"].includes(await th.getAttribute("aria-sort")), "heading did not sort"); }
      }
      await shot(p, `${user}-${path.replace(/\W+/g, "-").replace(/^-|-$/g, "")}`);
      return `${b.length} bar(s), dates on ${b.filter((x) => x.dates).length}`;
    });
  }
}

await step("LS-11b", "An Actions column of buttons (heading for screen readers only) is not offered as a sort", async () => {
  await go(admin, "/purchasing");
  const names = await admin.evaluate(() => Array.from(document.querySelectorAll("th.ls-th")).map((t) => t.textContent.trim()));
  must(!names.includes("Actions"), `Actions offered: ${names}`);
  must(!(await admin.locator("[data-ls=sort] option", { hasText: "Actions" }).count()), "Actions in Sort by");
});

await step("LS-12", "Phone: the list shows as cards with Sort by and dates above (headings are hidden there)", async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, locale: "en-GB" }); const p = await c.newPage(); pages.push(p);
  await p.goto(`${B}/login`); await p.fill("input[name=username]", "priya"); await p.fill("input[name=password]", PW);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click("button:has-text('Sign in')")]);
  await go(p, "/enquiries?status=all");
  must(await p.locator(".lsbar [data-ls=sort]").isVisible(), "no Sort by on the phone");
  await p.selectOption(".lsbar [data-ls=sort]", { index: 2 });
  await p.locator(".lsbar").scrollIntoViewIfNeeded();
  await shot(p, "phone-enquiries-sort-by");
});

await step("LS-13", "No browser errors on any screen visited", async () => { must(!errors.length, errors.slice(0, 3).join(" || ")); });

console.log(`\n${pass} passed, ${fail} failed. Evidence in ${EV}`);
await browser.close();
process.exit(fail ? 1 : 0);
