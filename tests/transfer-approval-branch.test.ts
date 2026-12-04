// UAT, 4 Dec: Procurement held its role at Yas only and approving an HQ to Yas transfer crashed the Approvals screen
// (the database refused to set the parts aside at HQ). Now such a login is not offered the approval, gets a plain
// message if it tries, and migration 059 gives Procurement logins every branch, after which the approval goes through.
import "./env";
import fs from "node:fs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { AppError } from "../lib/errors";
import * as so from "../lib/services/stock-ops";
import { inbox, act } from "../lib/services/workflow";
import "../lib/services/workflow-handlers";

const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p))[0];
let item: string, YAS: string, HQ: string;
before(async () => {
  await resetTestDb(true);
  await adminQuery("SELECT consolidate_to_four_roles()");
  item = (await one("SELECT id FROM item WHERE part_no = 'FLT-AIR-17801'")).id;
  YAS = await branchId("YAS"); HQ = await branchId("HQ");
  await adminQuery("INSERT INTO stock_balance (item_id, branch_id, on_hand, avg_cost) VALUES ($1,$2,10,5) ON CONFLICT (item_id, branch_id) DO UPDATE SET on_hand = 10", [item, HQ]);
});
after(async () => { await closePool(); });

test("a Procurement login without the supplying branch is not offered the transfer and gets a message, not a crash", async () => {
  await adminQuery("UPDATE user_branch_role SET branch_id = $1 WHERE user_id = (SELECT id FROM app_user WHERE username = 'anil')", [YAS]);
  const t = await so.requestTransfer(await ctxFor("priya", "YAS"), { from_branch_id: HQ, lines: [{ item_id: item, qty: "1" }] });
  const proc = await ctxFor("anil", "YAS");
  assert.equal((await inbox(proc)).find((x) => x.doc_id === t.id), undefined, "not offered");
  const task = await one("SELECT t.id FROM approval_task t JOIN approval_request r ON r.id = t.request_id WHERE r.doc_id = $1 AND t.status = 'pending'", [t.id]);
  await assert.rejects(act(proc, task.id, "approved"), (e: unknown) => e instanceof AppError && /no access to HQ/.test((e as Error).message));
  assert.equal((await one("SELECT status FROM transfer WHERE id = $1", [t.id])).status, "requested");
  assert.equal(Number((await one("SELECT reserved FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [item, HQ])).reserved), 0);

  // Migration 059 gives the Procurement login every branch; the approval then goes through and sets the part aside.
  await adminQuery(fs.readFileSync(new URL("../db/migrations/059_procurement_all_branches.sql", import.meta.url), "utf8"));
  assert.deepEqual((await adminQuery("SELECT ubr.branch_id FROM user_branch_role ubr JOIN app_user u ON u.id = ubr.user_id WHERE u.username = 'anil'")).map((r) => r.branch_id), [null]);
  const fixed = await ctxFor("anil", "YAS");
  const t2 = (await inbox(fixed)).find((x) => x.doc_id === t.id);
  assert.ok(t2, "offered once Procurement has every branch");
  await act(fixed, t2!.task_id, "approved");
  assert.equal((await one("SELECT status FROM transfer WHERE id = $1", [t.id])).status, "approved");
  assert.equal(Number((await one("SELECT reserved FROM stock_balance WHERE item_id = $1 AND branch_id = $2", [item, HQ])).reserved), 1);
});
