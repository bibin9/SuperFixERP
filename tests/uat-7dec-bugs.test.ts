// UAT 7 Dec, bugs found by the browser regression: a draft job card skipped the lower-odometer check at check-in, and
// a line-manager approval step went to a technician, who has no Approvals screen (the item waited 2 days).
// (The third, Load opening balances doing nothing, is a page button: covered by tests/uat/phase4-accounting.mjs.)
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, id } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import { addEnquiryLine, saveCheckin } from "../lib/services/jobs";
import { createEnquiry } from "../lib/services/enquiries";
import { saveQuotation, sendQuotation, recordDecisionsByStaff } from "../lib/services/quotations";
import { inbox, act } from "../lib/services/workflow";
import * as tm from "../lib/services/hr-time";
import "../lib/services/workflow-handlers";

const rejects = (p: Promise<unknown>, code: string, msg?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];

before(async () => {
  await resetTestDb(true);
  // As on UAT since the four roles (migration 046): Khalid, the line manager of Ramesh, is a technician with no
  // Approvals screen. (The test database keeps the older demo roles, where he was the foreman.)
  await adminQuery(`UPDATE user_branch_role SET role_id = (SELECT id FROM role WHERE code = 'technician')
                     WHERE user_id = (SELECT id FROM app_user WHERE username = 'khalid')`);
  assert.equal((await adminQuery("SELECT 1 FROM permission p JOIN role r ON r.id = p.role_id WHERE r.code = 'technician' AND p.screen = 'approvals'")).length, 0);
});
after(async () => { await closePool(); });

/** A draft job card made from the customer's yes, with the enquiry's odometer, not checked in yet. */
async function draftJob(enquiryOdo: number) {
  const priya = await ctxFor("priya", "YAS");
  const cust = await id("customer", "first_name = $1", ["Fatima"]), veh = await id("vehicle", "plate_number = $1", ["77120"]);
  await adminQuery("UPDATE vehicle SET odometer = NULL WHERE id = $1", [veh]); // the enquiry's own check is not under test here
  const svc = await id("service", "code = $1", ["BRK-FR"]);
  const e = await createEnquiry(priya, { follow_up_at: "2026-12-07T10:00", customer_id: cust, vehicle_id: veh, service_asked: "Brakes", source: "walk_in", odometer_in: String(enquiryOdo) });
  await addEnquiryLine(priya, e.id, { line_type: "labour", service_id: svc });
  const qt = await saveQuotation(priya, e.id, {});
  await sendQuotation(priya, qt.id);
  const ql = await adminQuery("SELECT id FROM quotation_line WHERE quotation_id = $1", [qt.id]);
  await recordDecisionsByStaff(priya, qt.id, Object.fromEntries(ql.map((l) => [l.id, "approved"])), "in_person", null);
  const jobId = (await one("SELECT converted_job_id FROM enquiry WHERE id = $1", [e.id])).converted_job_id as string;
  assert.ok(jobId, "the customer's yes made a draft job card");
  return { jobId, veh, priya };
}

test("UAT 7 Dec: a draft job card refuses a check-in odometer lower than the car's last reading, and accepts a higher one", async () => {
  const { jobId, veh, priya } = await draftJob(60110);
  await adminQuery("UPDATE vehicle SET odometer = 58200 WHERE id = $1", [veh]);
  const j0 = await one("SELECT odometer_in, checked_in_at FROM job_card WHERE id = $1", [jobId]);
  assert.equal(j0.odometer_in, 60110); assert.equal(j0.checked_in_at, null); // the draft carries the enquiry's reading
  await rejects(saveCheckin(priya, jobId, { damage: "[]", odometer_in: "5" }), "validation", /lower than the last recorded reading \(58200 km\)/);
  assert.equal((await one("SELECT checked_in_at FROM job_card WHERE id = $1", [jobId])).checked_in_at, null);
  await saveCheckin(priya, jobId, { damage: "[]", odometer_in: "60120" });
  const j1 = await one("SELECT odometer_in, checked_in_at FROM job_card WHERE id = $1", [jobId]);
  assert.equal(j1.odometer_in, 60120); assert.ok(j1.checked_in_at);
  assert.equal((await one("SELECT odometer FROM vehicle WHERE id = $1", [veh])).odometer, 60120);
});

test("UAT 7 Dec: keeping the draft's own reading is checked too", async () => {
  const { jobId, veh, priya } = await draftJob(1000);
  await adminQuery("UPDATE vehicle SET odometer = 70000 WHERE id = $1", [veh]);
  await rejects(saveCheckin(priya, jobId, { damage: "[]", odometer_in: "" }), "validation", /lower than the last recorded reading/);
});

// The step's own role is the Admin on UAT (four roles); the test database keeps the older roles (HR, branch manager).
const stepRole = async (taskSeq: number, docType: string) => (await one(
  `SELECT r.code FROM workflow_step s JOIN workflow w ON w.id = s.workflow_id JOIN role r ON r.id = s.approver_role_id
    WHERE w.doc_type = $1 AND s.seq = $2 AND s.enabled`, [docType, taskSeq])).code as string;

test("UAT 7 Dec: leave of a technician's team member skips the technician line manager and goes to the next approver at once", async () => {
  const ramesh = await ctxFor("ramesh", "YAS"); // Ramesh's line manager is Khalid, a technician
  const lv = await tm.requestLeave(ramesh, { leave_type: "annual", from_date: "2027-02-10", to_date: "2027-02-11", reason: "x" });
  const rq = await one("SELECT id, current_seq FROM approval_request WHERE doc_type = 'leave_request' AND doc_id = $1", [lv.id]);
  const tasks = await adminQuery("SELECT t.seq, t.approver_user_id, r.code FROM approval_task t LEFT JOIN role r ON r.id = t.approver_role_id WHERE t.request_id = $1", [rq.id]);
  assert.equal(tasks.length, 1); assert.equal(tasks[0].seq, 2); assert.equal(tasks[0].approver_user_id, null); assert.equal(tasks[0].code, await stepRole(2, "leave_request"));
  const log = await one("SELECT action, comment FROM approval_action WHERE request_id = $1 AND action = 'auto_approved'", [rq.id]);
  assert.match(log.comment, /Line manager: passed on to the next approver/);
  const next = await ctxFor("fatima.hr", "HQ");
  const t = (await inbox(next)).find((x) => x.request_id === rq.id);
  assert.ok(t, "in the next approver's inbox straight away");
  await act(next, t!.task_id, "approved");
  assert.equal((await one("SELECT status FROM leave_request WHERE id = $1", [lv.id])).status, "approved");
});

test("UAT 7 Dec: overtime (one line-manager step) of a technician's team member goes to the step's role, not the technician", async () => {
  const fatima = await ctxFor("fatima.hr", "HQ");
  const ramesh = await id("employee", "first_name = $1", ["Ramesh"]);
  const ot = await tm.requestOvertime(fatima, { employee_id: ramesh, work_date: "2026-12-01", hours: "2", ot_type: "normal", reason: "late job" });
  const rq = await one("SELECT id FROM approval_request WHERE doc_type = 'overtime_request' AND doc_id = $1", [ot.id]);
  const t = await one("SELECT approver_user_id, r.code FROM approval_task t LEFT JOIN role r ON r.id = t.approver_role_id WHERE t.request_id = $1", [rq.id]);
  assert.equal(t.approver_user_id, null); assert.equal(t.code, await stepRole(1, "overtime_request"));
  const holder = await one(`SELECT u.username FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id JOIN role r ON r.id = ubr.role_id
                             LEFT JOIN branch b ON b.id = ubr.branch_id
                             WHERE r.code = $1 AND (b.code = 'YAS' OR ubr.branch_id IS NULL) ORDER BY u.username LIMIT 1`, [t.code]);
  assert.ok((await inbox(await ctxFor(holder.username, "YAS"))).some((x) => x.request_id === rq.id), `in ${holder.username}'s inbox`);
});

test("UAT 7 Dec: a line manager who can open Approvals (a branch user) still gets the first step", async () => {
  const priya = await ctxFor("priya", "YAS"); // Priya's line manager is Yousef, a branch user
  const lv = await tm.requestLeave(priya, { leave_type: "annual", from_date: "2027-03-10", to_date: "2027-03-10", reason: "x" });
  const rq = await one("SELECT id FROM approval_request WHERE doc_type = 'leave_request' AND doc_id = $1", [lv.id]);
  const t = await one("SELECT t.seq, u.username FROM approval_task t JOIN app_user u ON u.id = t.approver_user_id WHERE t.request_id = $1", [rq.id]);
  assert.equal(t.seq, 1); assert.equal(t.username, "yousef");
  assert.ok((await inbox(await ctxFor("yousef", "YAS"))).some((x) => x.request_id === rq.id));
});
