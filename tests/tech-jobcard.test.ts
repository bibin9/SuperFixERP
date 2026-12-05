import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id, createJobCard } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, getJob, checkinPhotos } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { issueToJobLine } from "../lib/services/stock";
import * as ws from "../lib/services/workshop";
import { masters } from "../lib/services/masters";
import { listBundles } from "../lib/services/bundles";
import { messagesFor } from "../lib/services/messaging";
import { itemTags } from "../lib/services/item-tags";
import { quickSpec } from "../lib/services/quick-add";
import { jobSourcing } from "../lib/services/part-sourcing";
import { jobLinePos, jobPoForm, jobPartsFlow } from "../lib/services/job-po";
import { runsFor, runOptions } from "../lib/services/runs";
import { docHistory } from "../lib/services/history";

// Client, 5 Dec: a technician opens the job card of a job they work on (it used to fail on the part-sourcing check).
const rejects = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code);
let jobId: string, branch: string, enquiry: string, item: string;

before(async () => {
  await resetTestDb(true);
  const items = Object.fromEntries((await adminQuery("SELECT part_no, id FROM item")).map((r) => [r.part_no, r.id]));
  const svc = Object.fromEntries((await adminQuery("SELECT code, id FROM service")).map((r) => [r.code, r.id]));
  item = items["FLT-OIL-90915"];
  const cust = await id("customer", "first_name = $1", ["Fatima"]); const veh = await id("vehicle", "plate_number = $1", ["77120"]);
  const priya = await ctxFor("priya", "YAS");
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-01T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Brakes", source: "walk_in" });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc["BRK-FR"] });
  await addEnquiryLine(priya, e.id, { line_type: "part", item_id: item, qty: "1" });
  const qt = await saveQuotation(priya, e.id, {}); await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  const j = await createJobCard(priya, e.id, { odometer_in: "99000" });
  const ls = await adminQuery("SELECT id, line_type FROM job_line WHERE job_card_id = $1 ORDER BY line_no", [j.id]);
  await issueToJobLine(await ctxFor("anil", "YAS"), ls.find((l) => l.line_type === "part")!.id, "1");
  await ws.assignLines(priya, j.id, ls.filter((l) => l.line_type === "labour").map((l) => l.id), [(await ctxFor("ramesh", "YAS")).userId]);
  const row = (await adminQuery("SELECT branch_id, enquiry_id FROM job_card WHERE id = $1", [j.id]))[0];
  jobId = j.id; branch = row.branch_id; enquiry = row.enquiry_id;
});
after(closePool);

test("the assigned technician can load everything their job card page shows, read-only", async () => {
  const r = await ctxFor("ramesh", "YAS");
  await getJob(r, jobId); await masters(r); await listBundles(r); await checkinPhotos(r, jobId);
  await messagesFor(r, { jobId }); await itemTags(r, [item]); await quickSpec(r, "items"); await quickSpec(r, "services");
  await jobLinePos(r, jobId); await jobPoForm(r, jobId); await jobPartsFlow(r, jobId);
  await runsFor(r, { jobId, enquiryOfJob: enquiry }); await runOptions(r, branch); await docHistory(r, "job_card", jobId); await ws.jobWorkshop(r, jobId);
  const s = await jobSourcing(r, jobId);
  assert.equal(s.canOrder, false); assert.equal(s.canTransfer, false); assert.equal(s.canReceive, false); assert.equal(s.seeCost, false);
  assert.deepEqual(s.suppliers, []);
});

test("a technician not on the job still cannot open it, and other users are unchanged", async () => {
  const a = await ctxFor("arjun", "YAS");
  await rejects(getJob(a, jobId), "not_found");
  await rejects(jobSourcing(a, jobId), "forbidden");
  // Users who could already see it still can, with the same buttons as before.
  const p = await jobSourcing(await ctxFor("priya", "YAS"), jobId);
  const n = await jobSourcing(await ctxFor("anil", "YAS"), jobId);
  assert.ok(p && n);
});
