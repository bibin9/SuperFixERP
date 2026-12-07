import { Ctx } from "../access";
import { withTx } from "../db";
import { techniciansAt } from "./technicians";

/** Pick lists for forms. Masters are shared data (no branch scope). */
export async function masters(ctx: Ctx) {
  return withTx(ctx, async (c) => ({
    countries: (await c.query("SELECT code, name, id_types FROM country ORDER BY name")).rows,
    titles: (await c.query("SELECT code, name_en FROM customer_title WHERE active ORDER BY name_en")).rows,
    plates: (await c.query("SELECT code, name, code_label, code_values FROM plate_template WHERE active ORDER BY country_code <> 'AE', name")).rows,
    services: (await c.query("SELECT id, code, name_en, standard_hours, labour_rate, is_quick FROM service WHERE active ORDER BY name_en")).rows,
    // UAT, 3 Dec ("which branch has these parts?"): free stock here and at the other branches, shown when picking a part.
    items: (await c.query(
      `SELECT i.id, i.part_no, i.description, i.brand, i.list_price, i.category, i.item_type, i.search_codes codes,
              CASE WHEN i.item_type = 'service' THEN NULL ELSE coalesce((SELECT (sb.on_hand - sb.committed - sb.reserved)::float FROM stock_balance sb WHERE sb.item_id = i.id AND sb.branch_id = $1), 0) END free_here,
              (SELECT string_agg(b.code || ' ' || trim(to_char(sb.on_hand - sb.committed - sb.reserved, 'FM999999990.###')), ', ' ORDER BY b.code)
                 FROM stock_balance sb JOIN branch b ON b.id = sb.branch_id
                WHERE sb.item_id = i.id AND sb.branch_id IS DISTINCT FROM $1 AND b.active AND sb.on_hand - sb.committed - sb.reserved > 0 AND i.item_type <> 'service') free_other
         FROM item i WHERE i.active ORDER BY i.part_no`, [ctx.currentBranchId ?? null])).rows,
    branches: (await c.query("SELECT id, code, name_en FROM branch WHERE active ORDER BY code")).rows,
    suppliers: (await c.query("SELECT id, code, name_en FROM supplier WHERE active ORDER BY name_en")).rows,
    taxCodes: (await c.query("SELECT code, name, rate FROM tax_code WHERE active ORDER BY code")).rows,
    bays: ctx.currentBranchId ? (await c.query("SELECT id, code FROM bay WHERE branch_id = $1 AND active ORDER BY code", [ctx.currentBranchId])).rows : [],
    paymentMethods: (await c.query("SELECT code, name, needs_reference, posting_event FROM payment_method WHERE active ORDER BY sort, name")).rows,
    // Client, 5 Dec: card types offered on a card payment (Admin, Master forms, Pick lists, card_type).
    cardTypes: (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'card_type' AND active ORDER BY sort, name_en")).rows,
    lookups: (await c.query("SELECT list, code, name_en FROM lookup_value WHERE active ORDER BY list, sort")).rows,
    // Client, 7 Dec: Bank and Cash ledgers offered wherever money is collected (cash or bank transfer), the usual one marked.
    intoLedgers: (await c.query(
      `SELECT a.id, a.code || ' · ' || a.name label, CASE WHEN a.sub_type = 'cash' OR a.account_group = 'Cash-in-hand' THEN 'cash' ELSE 'bank' END kind,
              EXISTS (SELECT 1 FROM account_mapping m WHERE m.account_id = a.id
                        AND m.event_key = CASE WHEN a.sub_type = 'cash' OR a.account_group = 'Cash-in-hand' THEN 'cash_drawer' ELSE 'bank' END) usual
         FROM account a WHERE a.active AND (a.sub_type IN ('bank','cash') OR a.account_group IN ('Bank accounts','Cash-in-hand','Bank OD accounts'))
          AND NOT EXISTS (SELECT 1 FROM account_mapping x WHERE x.account_id = a.id AND x.event_key IN ('card_clearing','pdc_received'))
        ORDER BY kind, a.code`)).rows as { id: string; label: string; kind: "cash" | "bank"; usual: boolean }[],
    technicians: ctx.currentBranchId ? await techniciansAt(c, ctx.currentBranchId) : [],
    ...(await carLists(c)),
  }));
}

/** Makes with their models, colours, insurers and payment terms (UAT, 2 Dec): the dropdowns on cars and customers. */
export async function carLists(c: { query: (q: string) => Promise<{ rows: any[] }> }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const makes = (await c.query("SELECT mk.name, coalesce(array_agg(md.name ORDER BY md.name) FILTER (WHERE md.id IS NOT NULL), '{}') models FROM vehicle_make mk LEFT JOIN vehicle_model md ON md.make_id = mk.id AND md.active WHERE mk.active GROUP BY mk.id ORDER BY mk.sort, mk.name")).rows as { name: string; models: string[] }[];
  return {
    makes,
    colours: (await c.query("SELECT name FROM vehicle_colour WHERE active ORDER BY sort, name")).rows.map((r) => r.name as string),
    insurers: (await c.query("SELECT name FROM insurance_company WHERE active ORDER BY name")).rows.map((r) => r.name as string),
    paymentTerms: (await c.query("SELECT name, days FROM payment_term WHERE active ORDER BY days")).rows as { name: string; days: number }[],
  };
}

/** "In stock 5 · QUS 3" for a part in a pick list; nothing for a service item (UAT, 3 Dec). */
export function stockText(i: { item_type?: string; free_here?: number | null; free_other?: string | null }) {
  if (i.item_type === "service" || i.free_here == null) return "";
  const here = Number(i.free_here) > 0 ? `in stock ${Number(i.free_here)}` : "not in stock here";
  return ` · ${here}${i.free_other ? ` · other branches: ${i.free_other}` : ""}`;
}
