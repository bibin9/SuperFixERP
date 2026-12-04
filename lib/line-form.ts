/**
 * Line edits sent with one Save under the line table (UAT, 2 Dec: no Save button on each line). The inputs are named
 * ln.<line id>.<field>; this groups them by line.
 */
export function linesFromForm(f: Record<string, unknown>, fields: readonly string[]) {
  const byLine = new Map<string, Record<string, string>>();
  for (const [k, v] of Object.entries(f)) {
    const m = /^ln\.([0-9a-f-]{36})\.([a-z_]+)$/.exec(k);
    if (!m || !fields.includes(m[2])) continue;
    if (!byLine.has(m[1])) byLine.set(m[1], {});
    byLine.get(m[1])![m[2]] = String(v ?? "").trim();
  }
  return byLine;
}

/** "Line 3: …" so the person sees which line an error is about. */
export function onLine(lineNo: unknown, e: unknown): never {
  if (e instanceof Error && lineNo != null && !e.message.startsWith("Line ")) e.message = `Line ${lineNo}: ${e.message}`;
  throw e;
}
