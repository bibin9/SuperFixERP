import type { PoolClient } from "pg";
import { Ctx, canAnywhere } from "../access";
import { withTx } from "../db";
import { docLinks } from "./doc-links";
import { TOKEN, type TextLinks } from "../linked-text";
export type { TextLinks };

/**
 * Client, 7 Dec: "wherever it shows, it should be a link". Free text such as a journal narration ("Issue to YAS-1485:
 * OIL-5W30-L Engine oil"), a next-step line ("The approved work is on job card HQ-0018") or a job history entry names
 * documents and parts by number. These helpers find those numbers and say which screen each one opens, so the text can
 * show them as links. Only numbers of real records the user may open become links (same screens as the global search;
 * row-level security keeps other branches' records out).
 */
const candidate = (w: string) => w.length >= 4 && w.length <= 40 && /[-\d]/.test(w) && /[A-Za-z]/.test(w);

export function tokensOf(texts: (string | null | undefined)[]) {
  const out = new Set<string>();
  for (const t of texts) if (t) for (const m of t.matchAll(TOKEN)) if (candidate(m[0])) out.add(m[0]);
  return [...out];
}

/** Document numbers and part numbers in the given texts, with the screen each opens. */
export async function textLinksTx(c: PoolClient, ctx: Ctx, texts: (string | null | undefined)[]): Promise<TextLinks> {
  const words = tokensOf(texts);
  if (!words.length) return {};
  const out: TextLinks = await docLinks(c, ctx, words);
  if (canAnywhere(ctx, "stock", "view")) {
    for (const r of (await c.query("SELECT part_no, id FROM item WHERE part_no = ANY($1)", [words.filter((w) => !out[w])])).rows) out[r.part_no] = `/stock/items/${r.id}`;
  }
  return out;
}

export function textLinks(ctx: Ctx, texts: (string | null | undefined)[]): Promise<TextLinks> {
  if (!tokensOf(texts).length) return Promise.resolve({});
  return withTx(ctx, (c) => textLinksTx(c, ctx, texts));
}

