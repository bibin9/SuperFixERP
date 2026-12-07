// Client, 7 Dec: customer and item names link to their profiles (the rows carry the ids the links need), the item is
// edited from its profile, and customers and items can be made inactive and active again.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { listCustomers, setCustomerActive } from "../lib/services/customers";
import { createEnquiry } from "../lib/services/enquiries";
import { listJobs } from "../lib/services/jobs";
import { listInvoices } from "../lib/services/billing";
import { listQuotations } from "../lib/services/quote-flow";
import { setMasterActive } from "../lib/services/master-forms";
import { listScope } from "../lib/access";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let cust: string, veh: string;

before(async () => {
  await resetTestDb(true);
  const r = await one("SELECT c.id, v.id vid FROM customer c JOIN vehicle v ON v.owner_customer_id = c.id WHERE NOT c.is_walk_in AND c.active ORDER BY c.customer_no LIMIT 1");
  cust = r.id; veh = r.vid;
});
after(async () => { await closePool(); });

test("job, quotation and invoice lists carry the customer id their name links to", async () => {
  const admin = await ctxFor("admin", "YAS");
  const jobs = await listJobs(listScope(admin));
  assert.ok(jobs.length && jobs.every((j) => typeof j.customer_id === "string"), "job rows have customer_id");
  const quotes = await listQuotations(listScope(admin), "", "", 0);
  assert.ok(quotes.every((q) => "customer_id" in q), "quotation rows have customer_id");
  const inv = await listInvoices(listScope(admin));
  assert.ok(inv.every((i) => "customer_id" in i), "invoice rows have customer_id");
});

test("a customer made inactive keeps their record, leaves the active list and cannot start a new enquiry; made active again", async () => {
  const priya = await ctxFor("priya", "YAS");
  await setCustomerActive(priya, cust, false);
  assert.equal((await one("SELECT active FROM customer WHERE id = $1", [cust])).active, false);
  assert.ok(!(await listCustomers(priya)).some((c) => c.id === cust), "not in the active list");
  assert.ok((await listCustomers(priya, "", 0, "inactive")).some((c) => c.id === cust), "in the inactive list");
  assert.ok((await listCustomers(priya, "", 0, "all")).some((c) => c.id === cust), "in the all list");
  await rejects(createEnquiry(priya, { follow_up_at: "2026-12-08T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Check", source: "walk_in" }), "validation");
  assert.ok(await one("SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'deactivate'", [cust]), "audited");
  await setCustomerActive(priya, cust, true);
  assert.ok((await listCustomers(priya)).some((c) => c.id === cust), "back in the active list");
});

test("the walk-in customer and a merged customer cannot be switched; a technician cannot change it", async () => {
  const admin = await ctxFor("admin", "YAS");
  const walkIn = (await one("SELECT id FROM customer WHERE is_walk_in LIMIT 1")).id;
  await rejects(setCustomerActive(admin, walkIn, false), "validation", /walk-in/);
  const other = (await one("SELECT id FROM customer WHERE NOT is_walk_in AND id <> $1 ORDER BY customer_no LIMIT 1", [cust])).id;
  await adminQuery("UPDATE customer SET active = false, merged_into = $2 WHERE id = $1", [other, cust]);
  await rejects(setCustomerActive(admin, other, true), "validation", /merged/);
  const ramesh = await ctxFor("ramesh", "YAS");
  await assert.rejects(setCustomerActive(ramesh, cust, false));
});

test("an item made inactive from its profile is no longer active; made active again", async () => {
  const admin = await ctxFor("admin", "YAS");
  const item = await id("item", "part_no = $1", ["FLT-OIL-90915"]);
  await setMasterActive(admin, "items", JSON.stringify([item]), false);
  assert.equal((await one("SELECT active FROM item WHERE id = $1", [item])).active, false);
  await setMasterActive(admin, "items", JSON.stringify([item]), true);
  assert.equal((await one("SELECT active FROM item WHERE id = $1", [item])).active, true);
});
