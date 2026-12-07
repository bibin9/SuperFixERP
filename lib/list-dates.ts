/**
 * From and To dates for the lists the server sends in blocks (client, 7 Dec: a date filter on every list).
 * The list's date filter (components/ListTools.tsx) puts ?from= and ?to= in the address when it filters on the
 * column the server knows (components/ServerDates.tsx); the list's query then keeps only rows in those dates, over
 * all of its history and not only the block on the screen.
 */
export type ListDates = { from: string; to: string };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/** The dates from the address, checked: anything that is not a yyyy-mm-dd date is ignored. */
export function listDates(sp?: Record<string, unknown> | null): ListDates {
  const f = String(one(sp?.from) ?? ""), t = String(one(sp?.to) ?? "");
  // A real day only (no 30 February), so the database never sees a date it cannot read.
  const ok = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(s)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
  return { from: ok(f) ? f : "", to: ok(t) ? t : "" };
}

/**
 * SQL for the dates on one column, using parameters $i (from) and $i+1 (to). A timestamp is read as its date in
 * Dubai; a date column is used as it is. The column is always written by our own code, never taken from the user.
 */
export function datesSql(col: string, i: number, kind: "date" | "timestamp" = "timestamp"): string {
  const e = kind === "date" ? col : `(${col} AT TIME ZONE 'Asia/Dubai')::date`;
  return `($${i}::text = '' OR ${e} >= NULLIF($${i}::text, '')::date) AND ($${i + 1}::text = '' OR ${e} <= NULLIF($${i + 1}::text, '')::date)`;
}
export const datesArgs = (d?: ListDates) => [d?.from ?? "", d?.to ?? ""];
