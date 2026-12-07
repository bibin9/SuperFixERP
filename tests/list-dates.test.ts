// Client, 7 Dec: "date filter and sort by fields wherever grids or lists are showing". The long lists the server
// sends in blocks filter on their date column with ?from= and ?to=; everything else is unchanged without them.
import "./env";
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery } from "./helpers";
import { ctxFor } from "../lib/ctx-helper";
import { listDates, datesSql } from "../lib/list-dates";
import { listJobs } from "../lib/services/jobs";
import { listEnquiries } from "../lib/services/enquiries";
import { listQuotations } from "../lib/services/quote-flow";
import { listInvoices, listAdvances } from "../lib/services/billing";
import { listCreditNotes } from "../lib/services/billing-more";
import { listCustomers } from "../lib/services/customers";
import { listVouchers, listSupplierPayments } from "../lib/services/accounting";
import { listPos, listBills } from "../lib/services/purchasing";
import { closePool } from "../lib/db";

before(async () => { await resetTestDb(true, true); });
after(async () => { await closePool(); });

const dubai = (v: unknown) => (v instanceof Date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(v) : String(v).slice(0, 10));

test("dates from the address are checked: only real yyyy-mm-dd dates are used", () => {
  assert.deepEqual(listDates({ from: "2026-12-01", to: "2026-12-07" }), { from: "2026-12-01", to: "2026-12-07" });
  for (const bad of ["01/12/2026", "2026-13-45", "x' OR 1=1 --", "2026-12-1", "2026-02-30", ""]) assert.deepEqual(listDates({ from: bad, to: bad }), { from: "", to: "" }, bad);
  assert.deepEqual(listDates({ from: ["2026-01-02", "2026-01-03"] }), { from: "2026-01-02", to: "" });
  assert.deepEqual(listDates(null), { from: "", to: "" });
  assert.match(datesSql("j.created_at", 6), /\(j\.created_at AT TIME ZONE 'Asia\/Dubai'\)::date >= NULLIF\(\$6::text, ''\)::date/);
  assert.match(datesSql("i.doc_date", 3, "date"), /i\.doc_date <= NULLIF\(\$4::text, ''\)::date/);
});

test("every long list keeps only rows inside From and To, and is unchanged without dates", async () => {
  const admin = await ctxFor("admin", "HQ");
  const yousef = await ctxFor("yousef", "YAS");
  // Move one row of each list well into the past, so a date range can tell old from new.
  await adminQuery(`UPDATE job_card SET created_at = '2025-03-10 10:00+04' WHERE id = (SELECT id FROM job_card ORDER BY created_at LIMIT 1)`);
  await adminQuery(`UPDATE enquiry SET created_at = '2025-03-10 10:00+04' WHERE id = (SELECT id FROM enquiry WHERE doc_no NOT LIKE 'LEGACY-%' ORDER BY created_at LIMIT 1)`);
  await adminQuery(`UPDATE customer SET created_at = '2025-03-10 10:00+04' WHERE id = (SELECT id FROM customer WHERE active ORDER BY created_at LIMIT 1)`);
  const cases: [string, (d?: { from: string; to: string }) => Promise<Record<string, unknown>[]>, string][] = [
    ["jobs", (d) => listJobs(yousef, "", "", 0, d), "created_at"],
    ["enquiries", (d) => listEnquiries(yousef, "", "", 0, d), "created_at"],
    ["quotations", (d) => listQuotations(yousef, "", "", 0, d), "created_at"],
    ["customers", (d) => listCustomers(admin, "", 0, "active", d), "created_at"],
    ["invoices", (d) => listInvoices(admin, {}, 0, d), "doc_date"],
    ["advances", (d) => listAdvances(admin, undefined, 0, d), "created_at"],
    ["credit notes", (d) => listCreditNotes(admin, 0, d), "created_at"],
    ["vouchers", (d) => listVouchers(admin, 0, d), "voucher_date"],
    ["supplier payments", (d) => listSupplierPayments(admin, {}, 0, d), "doc_date"],
    ["purchase orders", (d) => listPos(admin, "", 0, "", d), "doc_date"],
    ["supplier bills", (d) => listBills(admin, 0, d), "invoice_date"],
  ];
  for (const [name, list, col] of cases) {
    const all = await list();
    assert.deepEqual((await list({ from: "", to: "" })).map((r) => r.id), all.map((r) => r.id), `${name}: empty dates change nothing`);
    if (!all.length) continue;
    const days = all.map((r) => dubai(r[col])).filter((x) => x && x !== "null").sort();
    if (!days.length) continue;
    const pick = days[days.length - 1];
    const only = await list({ from: pick, to: pick });
    assert.ok(only.length > 0, `${name}: the newest day has rows`);
    assert.ok(only.every((r) => dubai(r[col]) === pick), `${name}: From = To = ${pick} keeps that day only`);
    assert.equal(only.length, all.filter((r) => dubai(r[col]) === pick).length, `${name}: every row of that day is kept`);
    assert.ok((await list({ from: "2000-01-01", to: "2000-01-31" })).length === 0, `${name}: a range with nothing in it is empty`);
    const fromOnly = await list({ from: days[0], to: "" });
    assert.equal(fromOnly.length, all.filter((r) => dubai(r[col]) >= days[0]).length, `${name}: From alone`);
    const toOnly = await list({ from: "", to: days[0] });
    assert.equal(toOnly.length, all.filter((r) => dubai(r[col]) <= days[0]).length, `${name}: To alone`);
  }
  // The job moved to 2025 comes back for its own day and not for today.
  const old = await listJobs(yousef, "", "", 0, { from: "2025-03-10", to: "2025-03-10" });
  const branchOld = (await adminQuery(`SELECT j.id FROM job_card j JOIN branch b ON b.id = j.branch_id WHERE b.code = 'YAS' AND (j.created_at AT TIME ZONE 'Asia/Dubai')::date = '2025-03-10'`)).map((r) => r.id);
  assert.deepEqual(old.map((r) => r.id).sort(), branchOld.sort());
});

test("the dates do not widen what a role may see: a technician still sees only their own jobs", async () => {
  const ramesh = await ctxFor("ramesh", "YAS");
  const own = await listJobs(ramesh);
  const ranged = await listJobs(ramesh, "", "", 0, { from: "2000-01-01", to: "2100-01-01" });
  assert.deepEqual(ranged.map((r) => r.id).sort(), own.map((r) => r.id).sort());
});
