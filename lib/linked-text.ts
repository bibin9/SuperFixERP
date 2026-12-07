/** Shared by the server lookup (lib/services/text-links.ts) and <LinkedText>: no database code here. */
export type TextLinks = Record<string, string>;

/** Words that can be a document or part number: letters and digits joined by - / . */
export const TOKEN = /[A-Za-z0-9]+(?:[-/.][A-Za-z0-9]+)*/g;

/** Splits a text into plain parts and linked numbers, for <LinkedText>. */
export function splitLinked(text: string, links: TextLinks): { t: string; href?: string }[] {
  const out: { t: string; href?: string }[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    const href = links[m[0]];
    if (!href) continue;
    if (m.index! > at) out.push({ t: text.slice(at, m.index) });
    out.push({ t: m[0], href });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ t: text.slice(at) });
  return out;
}
