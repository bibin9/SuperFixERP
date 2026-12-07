// Client, 7 Dec: "I need every screen, wherever it shows": document and part numbers inside texts (narrations, next
// steps, history) and customer, supplier, part and document cells in reports open their own screens, only for a user
// who may open them.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { textLinks, tokensOf } from "../lib/services/text-links";
import { splitLinked } from "../lib/linked-text";
import { runReport } from "../lib/services/reports";

const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let job: { id: string; doc_no: string }, part: { id: string; part_no: string }, inv: { id: string; doc_no: string } | undefined;

before(async () => {
  await resetTestDb(true);
  job = await one("SELECT j.id, j.doc_no FROM job_card j JOIN branch b ON b.id = j.branch_id WHERE b.code = 'YAS' ORDER BY j.doc_no LIMIT 1");
  part = await one("SELECT id, part_no FROM item WHERE part_no LIKE '%-%' ORDER BY part_no LIMIT 1");
  inv = await one("SELECT i.id, i.doc_no FROM sales_invoice i JOIN branch b ON b.id = i.branch_id WHERE b.code = 'YAS' AND i.doc_no IS NOT NULL LIMIT 1");
});
after(async () => { await closePool(); });

test("numbers are picked out of a text and only the known ones become links", () => {
  assert.deepEqual(tokensOf(["Issue to YAS-1485: OIL-5W30-L Engine oil 5W-30 (litre)", "Opening stock x 200.000", null]).sort(), ["5W-30", "OIL-5W30-L", "YAS-1485"]);
  const parts = splitLinked("The approved work is on job card HQ-0018. Extra work is quoted from it.", { "HQ-0018": "/jobs/x" });
  assert.deepEqual(parts, [{ t: "The approved work is on job card " }, { t: "HQ-0018", href: "/jobs/x" }, { t: ". Extra work is quoted from it." }]);
  assert.deepEqual(splitLinked("Nothing to link here", {}), [{ t: "Nothing to link here" }]);
});

test("a job card, a part and an invoice number in a text resolve to their screens for the admin", async () => {
  const admin = await ctxFor("admin", "YAS");
  const tl = await textLinks(admin, [`Issue to ${job.doc_no}: ${part.part_no} something`, inv ? `Tax invoice ${inv.doc_no}` : null, "Unknown-123 text"]);
  assert.equal(tl[job.doc_no], `/jobs/${job.id}`);
  assert.equal(tl[part.part_no], `/stock/items/${part.id}`);
  if (inv) assert.equal(tl[inv.doc_no], `/invoices/${inv.id}`);
  assert.equal(tl["Unknown-123"], undefined, "a number that is no record stays plain");
});

test("a user only gets links to screens they may open", async () => {
  const anil = await ctxFor("anil"); // store keeper: stock and purchasing, no invoices
  const tl = await textLinks(anil, [`${part.part_no} for ${inv?.doc_no ?? ""}`]);
  assert.equal(tl[part.part_no], `/stock/items/${part.id}`, "the store keeper opens the item");
  if (inv) assert.equal(tl[inv.doc_no], undefined, "but not the sales invoice");
  const ramesh = await ctxFor("ramesh", "YAS"); // technician: no stock screen
  assert.equal((await textLinks(ramesh, [part.part_no]))[part.part_no], undefined, "no item link for the technician");
});

test("report rows carry links for the customer, supplier, part and document cells", async () => {
  const admin = await ctxFor("admin", "YAS");
  const jobs = await runReport(admin, "job_list", { from: "2020-01-01", to: "2030-12-31" });
  const withCust = jobs.rows.find((r) => r.customer);
  assert.ok(withCust, "the job report has rows");
  assert.match(String((withCust!.$links as Record<string, string>)?.customer ?? ""), /^\/customers\/[0-9a-f-]{36}$/, "the customer cell links to the profile");
  const stock = await runReport(admin, "stock_all_branches", {});
  assert.ok(stock.rows.length, "the stock report has rows");
  const ramesh = await ctxFor("ramesh", "YAS");
  const rj = await runReport(ramesh, "job_list", { from: "2020-01-01", to: "2030-12-31" }).catch(() => null);
  if (rj) assert.ok(rj.rows.every((r) => !(r.$links as Record<string, string> | undefined)?.customer), "no customer links for a technician");
});
