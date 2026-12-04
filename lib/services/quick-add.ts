import { Ctx, Screen, can, canAnywhere } from "../access";
import { withTx } from "../db";
import { invalid } from "../errors";
import { createCustomer, createVehicle } from "./customers";
import { MASTERS, masterModule, saveMaster } from "./master-forms";
import { carLists } from "./masters";

/**
 * "+ New" from the place a master is picked (a customer on an enquiry, a part on a job line, a supplier
 * on a purchase order): a short form in a popup that saves the record through the same service as the
 * master screen, with the same checks, and hands back the new record for the picker to select.
 */

/** customer, vehicle, any master key (items, suppliers, bays, tax-codes…) or list:<pick list> (list:delay_reason…). */
export type QuickKind = string;
export type QField = {
  name: string; label: string; type: "text" | "number" | "select" | "date" | "bool" | "time";
  required?: boolean; options?: [string, string][]; def?: string; hint?: string; pattern?: string;
  /** Show only while another field has one of these values. */
  showIf?: [string, string[]];
  /** Options that depend on another field's value. */
  dep?: { on: string; map: Record<string, [string, string][]> };
  /** An ID number: limited to the length and characters of the ID type in this other field. */
  idOf?: string;
  /** A VIN: 17 characters, with a scan button; a scanned VIN cannot be typed over. */
  vin?: boolean;
};
export type QuickSpec = { kind: QuickKind; title: string; fields: QField[] };
export type QuickResult = { ok: true; id: string; label: string } | { ok: false; err: string; field?: string; dups?: { kind: string; id: string; label: string }[]; blocked?: boolean };

/** Which "+ New" buttons this user may see (the save is checked again by the service). */
export function canQuickAdd(ctx: Ctx, kind: QuickKind) {
  if (kind === "customer" || kind === "vehicle") return can(ctx, "customers", "create");
  const d = MASTERS.find((m) => m.key === (kind.startsWith("list:") ? "lists" : kind));
  if (!d || d.noCreate) return false;
  const from = addFrom(kind);
  return canAnywhere(ctx, masterModule(d), "create") || (!!from && canAnywhere(ctx, from, "create"));
}

/**
 * Everyday lists can be added to from the dropdown by whoever creates the documents that use them (UAT, 2 Dec):
 * a part by whoever raises stock documents, a supplier by whoever raises purchase orders, a service or an enquiry
 * source by whoever makes job cards. Changing or switching off a record stays on the master screen. Lists that set
 * money rules (tax codes, payment methods, accounts, price lists) stay with the Admin.
 */
const ADD_FROM: Record<string, Screen> = {
  "vehicle-makes": "customers", "vehicle-models": "customers", "vehicle-colours": "customers", "insurance-companies": "customers", skills: "workshop",
  items: "stock", suppliers: "purchasing", services: "jobs", complaints: "jobs", bays: "jobs", titles: "customers", plates: "customers", countries: "customers",
  "list:enquiry_source": "jobs", "list:lost_reason": "jobs", "list:complaint_source": "customers", "list:delay_reason": "jobs", "list:pause_reason": "workshop",
  "list:service_category": "jobs", "list:adjustment_reason": "stock", "list:supplier_return_reason": "stock", "list:item_category": "stock", "list:uom": "stock",
  "list:expense_type": "purchasing", "list:credit_note_reason": "invoices", "list:price_level": "customers", "list:licence_authority": "customers",
  "list:emirate": "customers", "list:insurance_category": "customers", "list:bay_type": "jobs",
  // Client, 4 Dec: brands are a pick list; whoever adds parts can add a brand.
  "list:item_brand": "stock",
};
function addFrom(kind: string): Screen | null {
  if (MASTERS.find((m) => m.key === kind)?.module) return null; // HR lists are kept by HR, who can add them already
  return ADD_FROM[kind] ?? null;
}

/** Every kind of "+ Add new" this user may use, for the dropdowns of the whole app (UAT, 2 Dec). */
export function quickKinds(ctx: Ctx): string[] {
  const out = ["customer", "vehicle", ...MASTERS.filter((m) => m.key !== "lists").map((m) => m.key)].filter((k) => canQuickAdd(ctx, k));
  if (canQuickAdd(ctx, "list:x")) out.push("list:*");
  else out.push(...Object.keys(ADD_FROM).filter((k) => k.startsWith("list:") && canQuickAdd(ctx, k)));
  return out;
}

/** The module that lets this user add to the list from a dropdown, when the master screen itself does not. */
function viaFrom(ctx: Ctx, kind: string): Screen | undefined {
  const d = MASTERS.find((m) => m.key === (kind.startsWith("list:") ? "lists" : kind))!;
  if (canAnywhere(ctx, masterModule(d), "create")) return undefined;
  const from = addFrom(kind);
  return from && canAnywhere(ctx, from, "create") ? from : undefined;
}

const listName = (kind: string) => {
  const n = kind.slice(5);
  if (!/^[a-z_]{2,40}$/.test(n)) throw invalid("This list cannot be added to here.");
  return n;
};

const MASTER_FIELDS: Record<string, string[]> = {
  items: ["part_no", "description", "brand", "category", "uom", "list_price", "vat_code", "item_type"],
  services: ["code", "name_en", "category", "standard_hours", "labour_rate", "vat_code"],
  suppliers: ["code", "name_en", "trn", "country_code", "phone", "payment_terms_days", "credit_limit"],
};
const MASTER_DEFAULTS: Record<string, Record<string, string>> = {
  items: { vat_code: "SR", item_type: "stock", uom: "EA" },
  services: { vat_code: "SR", standard_hours: "1" },
  suppliers: { country_code: "AE", payment_terms_days: "30", credit_limit: "0" },
};
const TITLES: Record<string, string> = { items: "New part", services: "New service", suppliers: "New supplier" };

export async function quickSpec(ctx: Ctx, kind: QuickKind): Promise<QuickSpec | null> {
  if (!canQuickAdd(ctx, kind)) return null;
  return withTx(ctx, async (c) => {
    if (kind === "customer") {
      const countries = (await c.query("SELECT code, name, id_types FROM country WHERE active ORDER BY code <> 'AE', name")).rows;
      const titles = (await c.query("SELECT code, name_en FROM customer_title WHERE active ORDER BY name_en")).rows;
      const ids = Object.fromEntries(countries.map((x) => [x.code, (x.id_types ?? []).map((t: string) => [t, t] as [string, string])]));
      const person: [string, string[]] = ["customer_type", ["individual"]], firm: [string, string[]] = ["customer_type", ["corporate", "government"]];
      return { kind, title: "New customer", fields: [
        { name: "customer_type", label: "Customer type", type: "select", required: true, def: "individual", options: [["individual", "Individual"], ["corporate", "Company"], ["government", "Government"]] },
        { name: "title", label: "Title", type: "select", required: true, showIf: person, options: titles.map((t) => [t.code, t.name_en]) },
        { name: "first_name", label: "First name", type: "text", required: true, showIf: person },
        { name: "last_name", label: "Last name (optional)", type: "text", showIf: person },
        { name: "company_name", label: "Company name", type: "text", required: true, showIf: firm },
        { name: "trade_licence_no", label: "Trade licence no.", type: "text", required: true, showIf: firm },
        { name: "country_code", label: "Country", type: "select", required: true, def: "AE", options: countries.map((x) => [x.code, x.name]) },
        { name: "mobile", label: "Mobile", type: "text", required: true, hint: "For example 050 123 4567" },
        { name: "id_type", label: "ID type (optional)", type: "select", showIf: person, dep: { on: "country_code", map: ids } },
        { name: "id_number", label: "ID number", type: "text", showIf: person, idOf: "id_type" },
        { name: "email", label: "Email", type: "text" },
      ] };
    }
    if (kind === "vehicle") {
      const plates = (await c.query("SELECT code, name, code_values FROM plate_template WHERE active ORDER BY country_code <> 'AE', name")).rows;
      const codes = Object.fromEntries(plates.map((p) => [p.code, (p.code_values ?? []).map((v: string) => [v, v] as [string, string])]));
      const cars = await carLists(c);
      const pairs = (xs: string[]) => xs.map((x) => [x, x] as [string, string]);
      return { kind, title: "New car", fields: [
        { name: "registered_in", label: "Registered in", type: "select", required: true, def: "AUH", options: plates.map((p) => [p.code, p.name]) },
        { name: "plate_code", label: "Plate code", type: "text", required: true, dep: { on: "registered_in", map: codes } },
        { name: "plate_number", label: "Plate number", type: "text", required: true },
        { name: "make", label: "Make", type: "select", required: true, options: pairs(cars.makes.map((m) => m.name)) },
        { name: "model", label: "Model", type: "select", required: true, dep: { on: "make", map: Object.fromEntries(cars.makes.map((m) => [m.name, pairs(m.models)])) } },
        { name: "model_year", label: "Year", type: "number", required: true },
        { name: "vin", label: "VIN (17 characters)", type: "text", vin: true },
        { name: "vin_missing_reason", label: "If no VIN, why", type: "text", hint: "Needed when the VIN is left empty" },
        { name: "colour", label: "Colour", type: "select", options: pairs(cars.colours) }, { name: "odometer", label: "Odometer (km)", type: "number" },
      ] };
    }
    if (kind.startsWith("list:")) {
      const n = listName(kind);
      const title = (await c.query("SELECT 1 FROM lookup_value WHERE list = $1 LIMIT 1", [n])).rowCount ? n.replace(/_/g, " ") : null;
      if (!title) throw invalid("This list cannot be added to here.");
      return { kind, title: `New ${title}`, fields: [
        { name: "name_en", label: "Name (English)", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      ] };
    }
    const d = MASTERS.find((m) => m.key === kind);
    if (!d) throw invalid("This list cannot be added to here.");
    const fields: QField[] = [];
    for (const name of MASTER_FIELDS[kind] ?? d.fields.map((x) => x.name)) {
      const f = d.fields.find((x) => x.name === name)!;
      let options: [string, string][] | undefined;
      if (f.values) options = f.values;
      else if (f.lookup) options = (await c.query("SELECT code, name_en FROM lookup_value WHERE list = $1 AND active ORDER BY sort, name_en", [f.lookup])).rows.map((r) => [r.code, r.name_en]);
      else if (f.sql) options = (await c.query({ text: f.sql, rowMode: "array" })).rows.map((r) => [String(r[0]), String(r[1])]);
      const def = MASTER_DEFAULTS[kind]?.[name];
      fields.push({ name, label: f.label, type: f.type === "select" ? "select" : f.type === "number" ? "number" : f.type === "bool" ? "bool" : f.type === "date" ? "date" : f.type === "time" ? "time" : "text",
        required: f.required, options, hint: f.hint, pattern: f.pattern, def: options && def && !options.some(([v]) => v === def) ? options[0]?.[0] : def });
    }
    return { kind, title: TITLES[kind] ?? `New: ${d.title.toLowerCase()}`, fields };
  });
}

/** Saves the new record and returns its id and the text its picker shows. */
export async function quickSave(ctx: Ctx, kind: QuickKind, f: Record<string, string>): Promise<QuickResult> {
  if (kind === "customer") {
    const r = await createCustomer(ctx, { ...f, whatsapp: true });
    if (r.duplicates) return { ok: false, err: "A customer with this mobile already exists.", dups: r.duplicates };
    return { ok: true, id: r.id!, label: await labelOf(ctx, kind, r.id!) };
  }
  if (kind === "vehicle") {
    if (!f.owner_customer_id) throw invalid("Pick or add the customer first, then add the car.");
    const r = await createVehicle(ctx, f);
    if (r.duplicates) {
      const blocked = r.duplicates.some((d) => d.kind === "vin");
      return { ok: false, err: blocked ? "A car with this VIN already exists." : "A car with this plate already exists.", dups: r.duplicates, blocked };
    }
    return { ok: true, id: r.id!, label: await labelOf(ctx, kind, r.id!) };
  }
  if (kind.startsWith("list:")) {
    // A pick-list value: the code is made from the name, so the user only types the name.
    const list = listName(kind);
    const name = (f.name_en ?? "").trim();
    if (!name) throw invalid("Name is required.", { field: "name_en" });
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 34) || "item";
    const taken = await withTx(ctx, async (c) => new Set((await c.query("SELECT code FROM lookup_value WHERE list = $1", [list])).rows.map((r) => r.code as string)));
    if (!taken.size) throw invalid("This list cannot be added to here.");
    let code = base; for (let i = 2; taken.has(code); i++) code = `${base}_${i}`;
    await saveMaster(ctx, "lists", { list, code, name_en: name, name_ar: f.name_ar ?? "", sort: "100" }, null, { addFrom: viaFrom(ctx, kind) });
    return { ok: true, id: code, label: name };
  }
  const d = MASTERS.find((m) => m.key === kind);
  if (!d || d.noCreate) throw invalid("This list cannot be added to here.");
  const allowed = MASTER_FIELDS[kind] ?? d.fields.map((x) => x.name);
  // Fields not on the short form keep the master's defaults (empty).
  const form = Object.fromEntries(Object.entries(f).filter(([k]) => allowed.includes(k)));
  const r = await saveMaster(ctx, kind, form, null, { addFrom: viaFrom(ctx, kind) });
  const keys = JSON.parse(r.key) as string[];
  // Payment terms are picked by their number of days.
  const id = kind === "payment-terms" ? String(parseInt(form.days ?? "", 10)) : keys[keys.length - 1];
  return { ok: true, id, label: kind === "payment-terms" ? String(form.name ?? id) : await labelOf(ctx, kind, id) };
}

async function labelOf(ctx: Ctx, kind: QuickKind, id: string) {
  return withTx(ctx, async (c) => {
    const known: Record<string, string> = {
      customer: `SELECT CASE WHEN customer_type = 'individual' THEN concat_ws(' ', title, first_name, last_name) ELSE 'M/s. ' || company_name END || ' · ' || mobile FROM customer WHERE id = $1`,
      vehicle: `SELECT concat_ws(' ', registered_in, plate_code, plate_number) || ' · ' || make || ' ' || model FROM vehicle WHERE id = $1`,
      items: `SELECT part_no || ' · ' || description FROM item WHERE id = $1`,
      services: `SELECT name_en || ' · ' || trim_scale(standard_hours)::text || ' h' FROM service WHERE id = $1`,
      suppliers: `SELECT code || ' · ' || name_en FROM supplier WHERE id = $1`,
    };
    let text = known[kind];
    if (!text) {
      // Any other master: its name (or description, or code), read by its key. Table and columns come from the registry.
      const d = MASTERS.find((m) => m.key === kind)!;
      const col = ["name_en", "name", "description", "label", "code"].find((n) => d.fields.some((x) => x.name === n)) ?? d.pk[0];
      text = `SELECT "${col}"::text FROM "${d.table}" WHERE "${d.pk[d.pk.length - 1]}"::text = $1`;
    }
    return String((await c.query({ text, values: [id], rowMode: "array" })).rows[0]?.[0] ?? id);
  });
}
