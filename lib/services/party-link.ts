import type { Ctx } from "../access";
import { withTx } from "../db";

/**
 * Client, 7 Dec: after a voucher is saved, its message carries a link to the customer's (or the supplier's) profile,
 * and stock documents link the item's profile. The redirect gets cust / supp / item; the Flash message shows the link.
 */
export type PartyRef = { customer?: string | null; supplier?: string | null; item?: string | null; invoice?: string; advance?: string; voucher?: string; bill?: string };

export async function withParty(ctx: Ctx, url: string, ref: PartyRef) {
  let { customer, supplier, item } = ref;
  try {
    if (ref.invoice || ref.advance || ref.voucher || ref.bill) await withTx(ctx, async (c) => {
      if (ref.invoice && !customer) customer = (await c.query("SELECT customer_id FROM sales_invoice WHERE id = $1", [ref.invoice])).rows[0]?.customer_id;
      if (ref.advance && !customer) customer = (await c.query("SELECT customer_id FROM customer_advance WHERE id = $1", [ref.advance])).rows[0]?.customer_id;
      if (ref.bill && !supplier) supplier = (await c.query("SELECT supplier_id FROM supplier_bill WHERE id = $1", [ref.bill])).rows[0]?.supplier_id;
      if (ref.voucher) {
        const p = (await c.query("SELECT customer_id, supplier_id FROM voucher_line WHERE voucher_id = $1 AND (customer_id IS NOT NULL OR supplier_id IS NOT NULL) ORDER BY line_no LIMIT 1", [ref.voucher])).rows[0];
        customer = customer ?? p?.customer_id; supplier = supplier ?? p?.supplier_id;
      }
    });
  } catch { /* the link is a convenience: never fail the save for it */ }
  const add: [string, string | null | undefined][] = [["cust", customer], ["supp", supplier], ["item", item]];
  const [path, hash = ""] = url.split("#");
  const q = add.filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  return q ? `${path}${path.includes("?") ? "&" : "?"}${q}${hash ? `#${hash}` : ""}` : url;
}
