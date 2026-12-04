import type { PoolClient } from "pg";
import { Ctx } from "../access";
import { withTx } from "../db";

export type ItemTag = { brand: string | null; group: string | null };

/**
 * Brand and item group of the items behind document lines (client list, 4 Dec: shown and printed on every sales and
 * purchase screen and document). Pass any mix of item ids and line ids (job, GRN, invoice, trade order or purchase
 * order lines); the answer is keyed by the id given. The group is the item category's name from Masters.
 */
export async function itemTags(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Record<string, ItemTag>> {
  if (!ids.some(Boolean)) return {};
  return withTx(ctx, async (c) => itemTagsIn(c, ids));
}

/** The same, inside a transaction the caller already holds (printed documents, the customer's share link). */
export async function itemTagsIn(c: PoolClient, ids: (string | null | undefined)[]): Promise<Record<string, ItemTag>> {
  const want = [...new Set(ids.filter((x): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x)))];
  if (!want.length) return {};
  {
    const rows = (await c.query(
      `WITH r AS (SELECT unnest($1::uuid[]) id)
       SELECT r.id, nullif(btrim(i.brand), '') brand, coalesce(lv.name_en, i.category) grp
         FROM r JOIN item i ON i.id = coalesce(
                (SELECT x.id FROM item x WHERE x.id = r.id),
                (SELECT x.item_id FROM job_line x WHERE x.id = r.id),
                (SELECT x.item_id FROM grn_line x WHERE x.id = r.id),
                (SELECT x.item_id FROM sales_invoice_line x WHERE x.id = r.id),
                (SELECT x.item_id FROM sales_order_line x WHERE x.id = r.id),
                (SELECT x.item_id FROM po_line x WHERE x.id = r.id))
         LEFT JOIN lookup_value lv ON lv.list = 'item_category' AND lv.code = i.category`, [want])).rows;
    return Object.fromEntries(rows.map((r) => [r.id as string, { brand: r.brand as string | null, group: r.grp as string | null }]));
  }
}

/** The tag for a line: by its item, else by the line it came from. */
export function tagOf(tags: Record<string, ItemTag>, l: Record<string, unknown>): ItemTag | undefined {
  for (const k of ["item_id", "job_line_id", "grn_line_id", "invoice_line_id", "order_line_id", "po_line_id", "id"]) {
    const v = l[k];
    if (typeof v === "string" && tags[v]) return tags[v];
  }
  return undefined;
}
