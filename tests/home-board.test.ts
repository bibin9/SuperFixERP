// "Include workshop board also in home page" (5 Dec 2026): Home shows the workshop board under its tiles.
// A branch user sees the board of the branch chosen at the top; a user viewing all branches sees one board
// per branch that has cars; a user without the workshop board permission sees none.
import "./env";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetTestDb, adminQuery, branchId } from "./helpers";
import { closePool } from "../lib/db";
import { ctxFor } from "../lib/ctx-helper";
import { homeBoards, board } from "../lib/services/workshop";

let yas: string;
before(async () => { await resetTestDb(true); yas = await branchId("YAS"); });
after(async () => { await closePool(); });

test("branch manager: Home board is the Yas board, the same cars as Workshop board", async () => {
  const ctx = await ctxFor("yousef", "YAS");
  const h = await homeBoards(ctx);
  assert.ok(h);
  assert.equal(h.all, false);
  assert.equal(h.boards.length, 1);
  assert.equal(h.boards[0].branch.id, yas);
  const w = await board(ctx);
  assert.deepEqual(h.boards[0].jobs.map((j) => j.id).sort(), w.jobs.map((j) => j.id).sort());
  assert.ok(h.boards[0].jobs.length > 0, "demo data has cars at Yas");
});

test("admin viewing all branches: one board per branch with cars, empty branches left out", async () => {
  const ctx = await ctxFor("admin", "HQ");
  const h = await homeBoards(ctx);
  assert.ok(h);
  assert.equal(h.all, true);
  assert.ok(h.boards.some((b) => b.branch.id === yas));
  for (const b of h.boards) assert.ok(b.jobs.length > 0);
  const onSite = await adminQuery(`SELECT DISTINCT branch_id FROM job_card WHERE status IN ('approved','awaiting_parts','in_progress','quality_check','ready') OR (status = 'invoiced' AND delivered_at IS NULL)`);
  assert.deepEqual(h.boards.map((b) => b.branch.id).sort(), onSite.map((r) => r.branch_id).sort());
});

test("a user without the workshop board permission gets no board", async () => {
  const ctx = await ctxFor("yousef", "YAS");
  const none: typeof ctx = { ...ctx, perms: new Map(), grants: [] };
  assert.equal(await homeBoards(none), null);
});
