// UAT, 3 Dec: a tap clocks every line of the job card, so time is shown per job and never multiplied by the lines;
// in the background it is shared between the lines by their standard hours for "Average time per work type".
import "./env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { techMinutes, splitLineMinutes, mergedMs } from "../lib/services/workshop";

const at = (m: number) => new Date(Date.UTC(2026, 11, 3, 6, 0) + m * 60000);
const ev = (line: string, kind: string, m: number, reason?: string) => ({ job_line_id: line, kind, at: at(m), reason });

test("lines clocked together count once; their time is split by standard hours", () => {
  // A and B clocked together for 60 minutes, then a 15-minute pause on both, then B alone for 30 minutes.
  const es = [ev("A", "clock_in", 0), ev("B", "clock_in", 0), ev("A", "pause", 60, "break"), ev("B", "pause", 60, "break"),
    ev("A", "clock_out", 75), ev("B", "resume", 75), ev("B", "clock_out", 105)];
  const t = techMinutes(es);
  assert.equal(t.minutes, 90, "60 together plus 30 on B, not 150");
  assert.equal(Math.round(t.pauses.break), 15, "one 15-minute break, not two");
  const split = splitLineMinutes(es, { A: 2, B: 1 });
  assert.equal(split.A, 40);
  assert.equal(split.B, 50, "20 of the shared hour plus 30 alone");
  assert.equal(split.A + split.B, t.minutes);
  // No standard hours: shared evenly.
  const even = splitLineMinutes(es, {});
  assert.equal(even.A, 30); assert.equal(even.B, 60);
  assert.equal(mergedMs([[0, 10], [5, 20], [30, 40]]), 30);
});
