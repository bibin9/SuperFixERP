import Decimal from "decimal.js";
import { Ctx, can, canAnywhere, canSee } from "../access";
import { withTx } from "../db";
import { AppError, forbidden, invalid, notFound } from "../errors";
import { audit } from "./audit";
import { masterDef, saveMaster } from "./master-forms";
import { receiveStock } from "./stock";
import { str } from "../validate";

/**
 * Bulk stock upload (client, 7 Dec: "bulk upload option for stocks with a template"). The Stock by branch
 * screen gives a template (Excel or CSV); the filled file is checked first, line by line, and the user sees
 * what each line will do before anything is loaded. Posting the checked file loads every good line once,
 * through the same service as the single "Opening stock or a receipt without a purchase order" form:
 * stock in at the given cost, average cost updated, the journal posted, waiting jobs served first.
 * A part not yet in the item master is added from the same line (Description, Category… columns), the
 * same way "+ New part" adds one, so a new branch can load its parts and their stock from one file.
 */

export const UPLOAD_COLUMNS = [
  { key: "branch", label: "Branch", note: "Branch code, e.g. YAS. Leave empty for the branch chosen on the screen." },
  { key: "part_no", label: "Part no", note: "Required. An existing part is matched by its part no." },
  { key: "description", label: "Description", note: "New parts only (required for a new part)." },
  { key: "brand", label: "Brand", note: "New parts only." },
  { key: "category", label: "Category", note: "New parts only: code or name, e.g. parts, filters, oils. Default parts." },
  { key: "uom", label: "Unit", note: "New parts only: EA, L, KG, SET. Default EA." },
  { key: "item_type", label: "Item type", note: "New parts only: Inventory or Non-inventory (also stock, consumable, non_stock, service). Default Inventory." },
  { key: "list_price", label: "List price", note: "New parts only: selling price before VAT. Default 0." },
  { key: "vat_code", label: "Tax code", note: "New parts only: SR, ZR, EX… Default SR." },
  { key: "barcode", label: "Barcode", note: "New parts only, optional." },
  { key: "expense_account", label: "Expense account", note: "New Non-inventory parts only, optional: the account code, e.g. 5300." },
  { key: "qty", label: "Quantity", note: "Quantity to load. Leave empty to add the part only." },
  { key: "unit_cost", label: "Unit cost", note: "Cost per unit in AED, before VAT. Required with a quantity." },
] as const;
type ColKey = (typeof UPLOAD_COLUMNS)[number]["key"];

const HEAD_ALIAS: Record<string, ColKey> = {
  branch: "branch", branchcode: "branch", partno: "part_no", partnumber: "part_no", part: "part_no", item: "part_no", itemcode: "part_no", sku: "part_no",
  description: "description", name: "description", itemname: "description", brand: "brand", make: "brand", category: "category",
  unit: "uom", uom: "uom", itemtype: "item_type", type: "item_type", listprice: "list_price", price: "list_price", sellingprice: "list_price",
  taxcode: "vat_code", vatcode: "vat_code", tax: "vat_code", vat: "vat_code", barcode: "barcode", ean: "barcode", expenseaccount: "expense_account",
  quantity: "qty", qty: "qty", onhand: "qty", stock: "qty", unitcost: "unit_cost", cost: "unit_cost", costprice: "unit_cost", purchaseprice: "unit_cost",
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export const TEMPLATE_EXAMPLES: string[][] = [
  ["EXAMPLE", "FLT-AIR-1780", "Air filter Corolla", "Toyota", "filters", "EA", "Inventory", "45", "SR", "", "", "24", "28.50"],
  ["EXAMPLE", "WIP-BOSCH-24", "Wiper blade 24 inch", "Bosch", "accessories", "EA", "Inventory", "35", "SR", "", "", "10", "18"],
  ["EXAMPLE", "SHOP-RAGS", "Workshop rags (bag)", "", "consumables", "EA", "Non-inventory", "0", "SR", "", "", "", ""],
];

const ITEM_TYPES: Record<string, string> = {
  inventory: "stock", stock: "stock", stockitem: "stock", consumable: "consumable",
  noninventory: "non_stock", nonstock: "non_stock", nonstockitem: "non_stock", service: "service", serviceitem: "service",
};
const RECEIVABLE = new Set(["stock", "consumable"]);

export type UploadLine = {
  line: number; branch_code: string; branch_id: string | null; part_no: string; description: string;
  item_id: string | null; item_type: string; new_item: Record<string, string> | null;
  qty: string | null; unit_cost: string | null;
  action: "create" | "receive" | "create_receive" | "skip" | "error"; message: string;
};

function splitCsv(text: string): string[][] {
  const lines = String(text ?? "").replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  return lines.map((l) => {
    const out: string[] = []; let cur = "", q = false;
    for (let i = 0; i < l.length; i++) {
      const ch = l[i];
      if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (ch === "," && !q) { out.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  });
}

/** "1,250.5" → "1250.5"; an Excel float such as 28.499999999999996 → "28.5". */
function cleanNum(v: string, dp: number) {
  const s = v.replace(/,/g, "").replace(/^AED\s*/i, "").trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return s;
  const d = new Decimal(s);
  return d.decimalPlaces() > dp && /\.\d{10,}$/.test(s) ? d.toDecimalPlaces(dp).toString() : d.toString();
}

/** The branches where this user may load stock (the branch list on the upload form). */
export async function uploadBranches(ctx: Ctx) {
  return withTx(ctx, async (c) => (await c.query("SELECT id, code, name_en FROM branch WHERE active AND id = ANY($1::uuid[]) ORDER BY code", [ctx.branchIds])).rows
    .filter((b) => can(ctx, "stock", "create", b.id)) as { id: string; code: string; name_en: string }[]);
}

/**
 * Step 1: reads the file and decides, for every line, what posting will do. Nothing is loaded. The check
 * is kept (with the file name and who checked it) so that posting uses exactly what the user saw.
 */
export async function checkStockUpload(ctx: Ctx, f: { branch_id: string; kind: string; ref?: string; text: string; file_name?: string }) {
  if (!canAnywhere(ctx, "stock", "create")) throw forbidden("You cannot load stock.");
  const kind = f.kind === "receipt" ? "receipt" : f.kind === "opening" ? "opening" : null;
  if (!kind) throw invalid("Choose what you are loading: opening stock or a receipt without a purchase order.");
  if (!f.branch_id || !ctx.branchIds.includes(f.branch_id) || !can(ctx, "stock", "create", f.branch_id)) throw invalid("Choose a branch where you can load stock.");
  const all = splitCsv(f.text);
  if (!all.length) throw invalid("Choose the filled template (Excel .xlsx or CSV), or paste the lines.");
  const map = all[0].map((h) => HEAD_ALIAS[norm(h)] ?? null);
  if (!map.includes("part_no")) throw invalid(`The first row must be the template's header row, with a "Part no" column. Download the template and fill it in.`);
  const rows = all.slice(1);
  if (!rows.length) throw invalid("The file has the header row but no lines.");
  if (rows.length > 5000) throw invalid("Upload at most 5,000 lines at a time.");
  const itemFields = masterDef("items").fields.map((x) => x.name);
  const hasExpense = itemFields.includes("expense_account_id");

  const look = await withTx(ctx, async (c) => ({
    branches: new Map((await c.query("SELECT id, code FROM branch WHERE active")).rows.map((r) => [String(r.code).toUpperCase(), String(r.id)])),
    items: new Map((await c.query("SELECT id, part_no, description, item_type, active FROM item")).rows.map((r) => [String(r.part_no).toUpperCase(), r])),
    barcodes: new Set((await c.query("SELECT upper(barcode) b FROM item WHERE barcode IS NOT NULL")).rows.map((r) => r.b as string)),
    categories: (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'item_category' AND active")).rows as { code: string; name_en: string }[],
    uoms: (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'uom' AND active")).rows as { code: string; name_en: string }[],
    taxes: new Set((await c.query("SELECT code FROM tax_code WHERE active")).rows.map((r) => String(r.code).toUpperCase())),
    opened: new Set((await c.query("SELECT DISTINCT item_id || ':' || branch_id k FROM stock_move WHERE move_type = 'opening'")).rows.map((r) => r.k as string)),
    accounts: hasExpense ? new Map((await c.query("SELECT code, id FROM account WHERE account_type = 'expense' AND active")).rows.map((r) => [String(r.code).toUpperCase(), String(r.id)])) : new Map<string, string>(),
  }));
  const defCode = [...look.branches].find(([, id]) => id === f.branch_id)?.[0] ?? "";
  const pick = (list: { code: string; name_en: string }[], v: string) => list.find((x) => x.code.toLowerCase() === v.toLowerCase() || x.name_en.toLowerCase() === v.toLowerCase())?.code;
  const seenNew = new Map<string, number>(), seenOpen = new Map<string, number>();
  const lines: UploadLine[] = [];

  for (const [i, r] of rows.entries()) {
    const v: Partial<Record<ColKey, string>> = {};
    map.forEach((k, j) => { if (k && str(r[j])) v[k] = str(r[j]); });
    const line: UploadLine = { line: i + 2, branch_code: (v.branch ?? defCode).toUpperCase(), branch_id: null, part_no: str(v.part_no), description: str(v.description),
      item_id: null, item_type: "", new_item: null, qty: null, unit_cost: null, action: "error", message: "" };
    lines.push(line);
    const fail = (m: string) => { line.action = "error"; line.message = m; };
    if (line.branch_code === "EXAMPLE") { line.action = "skip"; line.message = "Example line from the template, not loaded."; continue; }
    if (!r.some((x) => str(x))) { line.action = "skip"; line.message = "Empty line."; continue; }
    line.branch_id = look.branches.get(line.branch_code) ?? null;
    if (!line.branch_id) { fail(`Branch "${line.branch_code}" not found. Use the branch code, for example YAS, or leave it empty.`); continue; }
    if (!ctx.branchIds.includes(line.branch_id) || !can(ctx, "stock", "create", line.branch_id)) { fail(`You cannot load stock at ${line.branch_code}.`); continue; }
    if (!line.part_no) { fail("Part no is empty."); continue; }

    // Quantity and cost
    if (v.qty !== undefined) {
      const q = cleanNum(v.qty, 3);
      if (!/^\d+(\.\d+)?$/.test(q) || new Decimal(q).lte(0)) { fail(`Quantity "${v.qty}" must be a number above 0.`); continue; }
      if (new Decimal(q).decimalPlaces() > 3) { fail("Quantity allows at most 3 decimals."); continue; }
      if (v.unit_cost === undefined) { fail("Unit cost is empty. Give the cost per unit with the quantity."); continue; }
      const uc = cleanNum(v.unit_cost, 4);
      if (!/^\d+(\.\d+)?$/.test(uc)) { fail(`Unit cost "${v.unit_cost}" must be a number, 0 or more.`); continue; }
      if (new Decimal(uc).decimalPlaces() > 4) { fail("Unit cost allows at most 4 decimals."); continue; }
      line.qty = q; line.unit_cost = uc;
    } else if (v.unit_cost !== undefined) { fail("Unit cost is given but Quantity is empty."); continue; }

    const item = look.items.get(line.part_no.toUpperCase());
    if (item) {
      if (!item.active) { fail(`Part ${item.part_no} is inactive. Make it active in the item master first.`); continue; }
      line.item_id = String(item.id); line.item_type = String(item.item_type); line.part_no = String(item.part_no);
      line.description = String(item.description);
      if (!line.qty) { line.action = "skip"; line.message = "Part already in the item master and no quantity given: nothing to load."; continue; }
      if (!RECEIVABLE.has(line.item_type)) { fail(`Part ${item.part_no} is a non-inventory item: it carries no stock. Remove the quantity, or use an inventory part.`); continue; }
    } else {
      if (seenNew.has(line.part_no.toUpperCase())) { fail(`Part ${line.part_no} is also new on line ${seenNew.get(line.part_no.toUpperCase())}. Add a new part once; load more of it on a later upload.`); continue; }
      if (!can(ctx, "stock", "create")) { fail(`Part ${line.part_no} is not in the item master, and you cannot add parts.`); continue; }
      if (!line.description) { fail(`Part ${line.part_no} is not in the item master. Give its Description (and Category, Unit…) to add it, or correct the part no.`); continue; }
      const typeIn = v.item_type ? ITEM_TYPES[norm(v.item_type)] : "stock";
      if (!typeIn) { fail(`Item type "${v.item_type}" is not known. Use Inventory or Non-inventory.`); continue; }
      const category = v.category ? pick(look.categories, v.category) : "parts";
      if (!category) { fail(`Category "${v.category}" is not in the list. Use one of: ${look.categories.map((x) => x.code).join(", ")}.`); continue; }
      const uom = v.uom ? pick(look.uoms, v.uom) : "EA";
      if (!uom) { fail(`Unit "${v.uom}" is not in the list. Use one of: ${look.uoms.map((x) => x.code).join(", ")}.`); continue; }
      const vat = (v.vat_code ?? "SR").toUpperCase();
      if (!look.taxes.has(vat)) { fail(`Tax code "${v.vat_code}" is not known. Use SR for standard VAT.`); continue; }
      const price = cleanNum(v.list_price ?? "0", 2);
      if (!/^\d+(\.\d+)?$/.test(price) || new Decimal(price).decimalPlaces() > 2) { fail(`List price "${v.list_price}" must be a number with at most 2 decimals.`); continue; }
      if (v.barcode && (!/^[A-Za-z0-9.\-]{3,40}$/.test(v.barcode) || look.barcodes.has(v.barcode.toUpperCase()))) {
        fail(look.barcodes.has(v.barcode.toUpperCase()) ? `Barcode ${v.barcode} already belongs to another part.` : `Barcode "${v.barcode}" may have only letters, digits, dots and dashes.`); continue;
      }
      const ni: Record<string, string> = { part_no: line.part_no, description: line.description, category, uom, item_type: typeIn, list_price: price, vat_code: vat };
      if (v.brand) ni.brand = v.brand;
      if (v.barcode) { ni.barcode = v.barcode; look.barcodes.add(v.barcode.toUpperCase()); }
      let note = "";
      if (v.expense_account) {
        if (RECEIVABLE.has(typeIn)) note = " Expense account ignored: it is for non-inventory parts.";
        else if (!hasExpense) note = " Expense account ignored: not available yet in the item master.";
        else { const acc = look.accounts.get(v.expense_account.toUpperCase()); if (!acc) { fail(`Expense account "${v.expense_account}" is not an expense account code.`); continue; } ni.expense_account_id = acc; }
      }
      if (line.qty && !RECEIVABLE.has(typeIn)) { fail(`Part ${line.part_no} is non-inventory: it carries no stock. Remove the quantity, or set Item type to Inventory.`); continue; }
      line.item_type = typeIn; line.new_item = ni;
      seenNew.set(line.part_no.toUpperCase(), line.line);
      line.action = line.qty ? "create_receive" : "create";
      line.message = (line.qty ? `New part added, then ${line.qty} loaded.` : "New part added to the item master, no stock loaded.") + note;
      if (!line.qty) continue;
    }

    if (kind === "opening") {
      const key = `${line.part_no.toUpperCase()}:${line.branch_id}`;
      if (line.item_id && look.opened.has(`${line.item_id}:${line.branch_id}`)) { line.action = "skip"; line.message = `Opening stock for ${line.part_no} at ${line.branch_code} is already loaded. For more stock use a receipt, or a stock adjustment to correct it.`; continue; }
      if (seenOpen.has(key)) { fail(`Opening stock for ${line.part_no} at ${line.branch_code} is already on line ${seenOpen.get(key)}. Give each part once per branch.`); continue; }
      seenOpen.set(key, line.line);
    }
    if (line.action !== "create_receive") { line.action = "receive"; line.message = `${line.qty} to load at ${line.branch_code}.`; }
  }

  const id = await withTx(ctx, async (c) => {
    const ins = await c.query("INSERT INTO stock_upload (branch_id, kind, ref, file_name, lines, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [f.branch_id, kind, str(f.ref) || null, str(f.file_name).slice(0, 200) || null, JSON.stringify(lines), ctx.userId]);
    await audit(c, ctx, "stock_upload", String(ins.rows[0].id), "check", { kind, lines: lines.length, file: f.file_name ?? null }, f.branch_id);
    return String(ins.rows[0].id);
  });
  return { id, summary: summarise(lines) };
}

export function summarise(lines: UploadLine[]) {
  const n = (a: UploadLine["action"][]) => lines.filter((l) => a.includes(l.action)).length;
  return { total: lines.length, ready: n(["create", "receive", "create_receive"]), newParts: n(["create", "create_receive"]), stock: n(["receive", "create_receive"]),
    skipped: n(["skip"]), errors: n(["error"]) };
}

export async function getStockUpload(ctx: Ctx, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const row = await withTx(ctx, async (c) => (await c.query(
    `SELECT u.*, b.code branch_code, cu.full_name created_name, pu.full_name posted_name FROM stock_upload u JOIN branch b ON b.id = u.branch_id
       LEFT JOIN app_user cu ON cu.id = u.created_by LEFT JOIN app_user pu ON pu.id = u.posted_by WHERE u.id = $1`, [id])).rows[0]);
  if (!row) return null;
  const lines = row.lines as UploadLine[];
  const cost = canSee(ctx, "purchase_cost");
  // Cost is shown only to those who may see purchase cost, as on the rest of the stock screens.
  const shown = cost ? lines : lines.map((l) => ({ ...l, unit_cost: l.unit_cost === null ? null : "—" }));
  return { id: String(row.id), branch_code: String(row.branch_code), kind: row.kind as "opening" | "receipt", ref: row.ref as string | null, file_name: row.file_name as string | null,
    status: row.status as "checked" | "posted" | "discarded", created_by: String(row.created_by), created_name: row.created_name as string | null, created_at: row.created_at as Date,
    posted_name: row.posted_name as string | null, posted_at: row.posted_at as Date | null,
    lines: shown, summary: summarise(lines), result: row.result as { line: number; ok: boolean; message: string }[] | null };
}

/**
 * Step 2: loads every good line of a checked upload, once. The upload is claimed first (checked → posted),
 * so a second press or a second person cannot load the same file twice. Each line then goes through the
 * normal services; a line refused at this point (say the part was changed meanwhile) is reported and the
 * rest still load.
 */
export async function postStockUpload(ctx: Ctx, id: string) {
  const u = await withTx(ctx, async (c) => {
    const r = (await c.query("SELECT * FROM stock_upload WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound("Upload not found.");
    if (r.status === "posted") throw invalid("This upload is already posted. Nothing was loaded twice.");
    if (r.status !== "checked") throw invalid("This upload was discarded. Check the file again to load it.");
    if (r.created_by !== ctx.userId && !can(ctx, "stock", "approve", r.branch_id)) throw forbidden("Only the person who checked this file can post it.");
    await c.query("UPDATE stock_upload SET status = 'posted', posted_by = $2, posted_at = now() WHERE id = $1", [id, ctx.userId]);
    return r;
  });
  const lines = u.lines as UploadLine[];
  const result: { line: number; ok: boolean; message: string }[] = [];
  let newParts = 0, loaded = 0, failed = 0;
  const ref = u.ref || (u.kind === "opening" ? "Opening stock (bulk upload)" : "Stock receipt (bulk upload)");
  for (const l of lines) {
    if (!["create", "receive", "create_receive"].includes(l.action)) continue;
    const at = { ...ctx, currentBranchId: l.branch_id };
    try {
      let itemId = l.item_id;
      if (l.new_item) {
        const existing = await withTx(ctx, async (c) => (await c.query("SELECT id FROM item WHERE upper(part_no) = upper($1)", [l.part_no])).rows[0]);
        if (existing) itemId = String(existing.id);
        else {
          await saveMaster(at, "items", l.new_item, null, { addFrom: "stock" });
          itemId = String((await withTx(ctx, async (c) => (await c.query("SELECT id FROM item WHERE upper(part_no) = upper($1)", [l.part_no])).rows[0]))?.id ?? "");
          if (!itemId) throw invalid("The part could not be added.");
          newParts++;
        }
      }
      if (l.qty) {
        if (u.kind === "opening") {
          const done = await withTx(at, async (c) => (await c.query("SELECT 1 FROM stock_move WHERE item_id = $1 AND branch_id = $2 AND move_type = 'opening' LIMIT 1", [itemId, l.branch_id])).rowCount);
          if (done) { result.push({ line: l.line, ok: false, message: `Opening stock for ${l.part_no} was loaded meanwhile; not loaded again.` }); failed++; continue; }
        }
        await receiveStock(at, { item_id: itemId!, qty: l.qty, unit_cost: l.unit_cost, kind: u.kind, ref });
        loaded++;
      }
      result.push({ line: l.line, ok: true, message: l.qty ? `${l.qty} loaded at ${l.branch_code}${l.new_item ? " (new part added)" : ""}.` : "New part added." });
    } catch (e) {
      if (e instanceof AppError || e instanceof Error) { failed++; result.push({ line: l.line, ok: false, message: e.message }); }
      else throw e;
    }
  }
  await withTx(ctx, async (c) => {
    await c.query("UPDATE stock_upload SET result = $2 WHERE id = $1", [id, JSON.stringify(result)]);
    await audit(c, ctx, "stock_upload", id, "post", { newParts, loaded, failed }, u.branch_id);
  });
  return { newParts, loaded, failed };
}

/** Throws away a checked upload that is not wanted (wrong file, too many errors). Nothing was loaded. */
export async function discardStockUpload(ctx: Ctx, id: string) {
  await withTx(ctx, async (c) => {
    const r = (await c.query("SELECT status, created_by, branch_id FROM stock_upload WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw notFound("Upload not found.");
    if (r.status !== "checked") throw invalid(r.status === "posted" ? "This upload is already posted; it cannot be discarded." : "This upload is already discarded.");
    if (r.created_by !== ctx.userId && !can(ctx, "stock", "approve", r.branch_id)) throw forbidden("Only the person who checked this file can discard it.");
    await c.query("UPDATE stock_upload SET status = 'discarded' WHERE id = $1", [id]);
    await audit(c, ctx, "stock_upload", id, "discard", null, r.branch_id);
  });
}

/** Recent uploads at the user's branches, newest first (the list under the upload form). */
export async function recentStockUploads(ctx: Ctx, limit = 5) {
  return withTx(ctx, async (c) => (await c.query(
    `SELECT u.id, u.kind, u.status, u.file_name, u.created_at, b.code branch_code, cu.full_name created_name, jsonb_array_length(u.lines) n
       FROM stock_upload u JOIN branch b ON b.id = u.branch_id LEFT JOIN app_user cu ON cu.id = u.created_by
      WHERE u.branch_id = ANY($1::uuid[]) ORDER BY u.created_at DESC LIMIT $2`, [ctx.branchIds, limit])).rows);
}

/** The template: header row, then the example lines, or (withParts) every inventory part with empty quantity and cost. */
export async function templateRows(ctx: Ctx, withParts: boolean): Promise<string[][]> {
  if (!withParts) return TEMPLATE_EXAMPLES;
  const code = await withTx(ctx, async (c) => (await c.query("SELECT code FROM branch WHERE id = $1", [ctx.currentBranchId])).rows[0]?.code ?? "");
  const items = await withTx(ctx, async (c) => (await c.query(
    "SELECT part_no, description, brand, category, uom, item_type, list_price, vat_code, barcode FROM item WHERE active AND item_type IN ('stock','consumable') ORDER BY part_no")).rows);
  return items.map((i) => [code, i.part_no, i.description, i.brand ?? "", i.category, i.uom, "Inventory", String(i.list_price), i.vat_code, i.barcode ?? "", "", "", ""]);
}
