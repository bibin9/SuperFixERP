import { blockSql, toChunk } from "../paging";
import { datesSql, datesArgs, type ListDates } from "@/lib/list-dates";
import type { PoolClient } from "pg";
import { Ctx, assertCan, canSee } from "../access";
import { withTx } from "../db";
import { invalid, notFound, conflict, forbidden } from "../errors";
import { audit, diff } from "./audit";
import { idRule } from "../id-rules";
import { normaliseMobile, normaliseVin, keptRule, optIsoDate, optStr, required, str, optInt, int, rule as fieldRule, optOdometer } from "../validate";
import { defaultLabel, ruleForIdType } from "../rules";

/** M02. Customers and vehicles are shared by every branch (CV-12). */

export type Duplicate = { kind: "mobile" | "vin" | "plate"; id: string; label: string };

async function country(c: PoolClient, code: string) {
  const r = await c.query("SELECT * FROM country WHERE code = $1", [code]);
  if (!r.rowCount) throw invalid("Choose a country.");
  return r.rows[0];
}

/** `show`: active customers (the default, as before), the inactive ones, or all (client, 7 Dec: Active / Inactive). */
export async function listCustomers(ctx: Ctx, q = "", offset = 0, show: "active" | "inactive" | "all" = "active", dates?: ListDates) {
  assertCan(ctx, "customers", "view");
  return toChunk(await withTx(ctx, async (c) => (await c.query(
    `WITH page AS (
       SELECT id, customer_no, customer_type, is_walk_in, title, first_name, last_name, company_name, mobile, email, created_at, active
         FROM customer WHERE ($2 = 'all' OR active = ($2 = 'active')) AND ($1 = '' OR customer_no ILIKE '%'||$1||'%' OR first_name ILIKE '%'||$1||'%' OR last_name ILIKE '%'||$1||'%'
             OR company_name ILIKE '%'||$1||'%' OR (regexp_replace($1,'\\D','','g') <> '' AND mobile LIKE '%'||regexp_replace($1,'\\D','','g')||'%'))
          AND ${datesSql("created_at", 3)}
        ORDER BY created_at DESC ${blockSql(offset)})
     -- Vehicles are counted for the 100 customers on the page only, in one pass (PERF-SQL-01).
     SELECT p.id, p.customer_no, p.customer_type, p.is_walk_in, p.title, p.first_name, p.last_name, p.company_name, p.mobile, p.email, p.active,
            coalesce(n.vehicles, 0) vehicles, p.created_at
       FROM page p
       LEFT JOIN (SELECT owner_customer_id, count(*) vehicles FROM vehicle WHERE owner_customer_id IN (SELECT id FROM page) GROUP BY 1) n
         ON n.owner_customer_id = p.id
      ORDER BY p.created_at DESC`, [q.trim(), show, ...datesArgs(dates)],
  )).rows), offset);
}

export const displayName = (r: { customer_type: string; title?: string | null; first_name?: string | null; last_name?: string | null; company_name?: string | null }) =>
  r.customer_type === "individual" ? [r.title, r.first_name, r.last_name].filter(Boolean).join(" ") : `M/s. ${r.company_name}`;

export async function getCustomer(ctx: Ctx, id: string) {
  assertCan(ctx, "customers", "view");
  return withTx(ctx, async (c) => {
    const r = await c.query("SELECT * FROM customer WHERE id = $1", [id]);
    if (!r.rowCount) throw notFound("Customer");
    const vehicles = (await c.query("SELECT * FROM vehicle WHERE owner_customer_id = $1 AND active ORDER BY created_at", [id])).rows;
    const consents = (await c.query("SELECT * FROM consent_log WHERE customer_id = $1 ORDER BY at DESC", [id])).rows;
    const drivers = (await c.query("SELECT * FROM customer_driver WHERE customer_id = $1 ORDER BY active DESC, name", [id])).rows;
    return { customer: r.rows[0], vehicles, consents, drivers };
  });
}

/** CV-08 duplicate check across all branches: mobile, VIN, plate. */
export async function findDuplicates(c: PoolClient, f: { mobile?: string | null; vin?: string | null; plateKey?: string | null; excludeCustomer?: string; excludeVehicle?: string }) {
  const out: Duplicate[] = [];
  if (f.mobile) {
    for (const r of (await c.query("SELECT * FROM customer WHERE mobile = $1 AND active AND id IS DISTINCT FROM $2", [f.mobile, f.excludeCustomer ?? null])).rows)
      out.push({ kind: "mobile", id: r.id, label: `${r.customer_no} ${displayName(r)} (${r.mobile})` });
  }
  if (f.vin) {
    for (const r of (await c.query("SELECT * FROM vehicle WHERE vin = $1 AND id IS DISTINCT FROM $2", [f.vin, f.excludeVehicle ?? null])).rows)
      out.push({ kind: "vin", id: r.id, label: `${r.make} ${r.model} ${r.registered_in} ${r.plate_code ?? ""} ${r.plate_number} VIN ${r.vin}` });
  }
  if (f.plateKey) {
    for (const r of (await c.query("SELECT * FROM vehicle WHERE plate_key = $1 AND active AND id IS DISTINCT FROM $2", [f.plateKey, f.excludeVehicle ?? null])).rows)
      out.push({ kind: "plate", id: r.id, label: `${r.make} ${r.model} ${r.registered_in} ${r.plate_code ?? ""} ${r.plate_number}` });
  }
  return out;
}

export type CustomerInput = Record<string, unknown>;

/** `before`: the stored customer when editing; a value saved before a rule existed is kept while it is not changed. */
async function buildCustomer(c: PoolClient, f: CustomerInput, before?: Record<string, unknown>) {
  const type = required(f.customer_type, "Customer type");
  if (!["individual", "corporate", "government"].includes(type)) throw invalid("Unknown customer type.");
  const ctry = await country(c, required(f.country_code, "Country"));
  const mobile = normaliseMobile(required(f.mobile, "Mobile"), ctry);
  const row: Record<string, unknown> = {
    customer_type: type,
    title: type === "individual" ? required(f.title, "Title") : null,
    first_name: type === "individual" ? required(f.first_name, "First name") : null,
    // Last name is optional: many customers give one name only.
    last_name: type === "individual" ? optStr(f.last_name) : null,
    company_name: type === "individual" ? null : required(f.company_name, "Company name"),
    name_ar: optStr(f.name_ar),
    country_code: ctry.code,
    mobile,
    whatsapp: f.whatsapp_shown === "1" ? f.whatsapp === "on" : f.whatsapp === undefined ? true : f.whatsapp === "on" || f.whatsapp === true || f.whatsapp === "true",
    email: keptRule("email", f.email, before?.email, "email"),
    // The ID is optional for an individual; if one part is given, the other is needed too.
    id_type: optStr(f.id_type),
    id_number: optStr(f.id_number),
    nationality: optStr(f.nationality),
    trn: keptRule("trn", f.trn, before?.trn, "trn"),
    address: optStr(f.address),
    price_level: str(f.price_level) || "retail",
    // E-invoicing details of a business buyer (PINT AE): Peppol ID, trade licence, structured address, contact.
    peppol_id: type === "individual" ? null : optStr(String(f.peppol_id ?? "").replace(/\s/g, "")),
    trade_licence_no: type === "individual" ? null : f.imported ? optStr(f.trade_licence_no) : required(f.trade_licence_no, "Trade licence no."),
    licence_authority: type === "individual" ? null : optStr(f.licence_authority),
    building_street: optStr(f.building_street),
    city: optStr(f.city),
    emirate: optStr(f.emirate),
    po_box: optStr(f.po_box),
    contact_person: type === "individual" ? null : optStr(f.contact_person),
    contact_phone: type === "individual" ? null : keptRule("phone", f.contact_phone, before?.contact_phone, "contact_phone", "Contact phone"),
    preferred_channel: str(f.preferred_channel) || "whatsapp",
    marketing_consent: f.marketing_consent === "on" || f.marketing_consent === true || f.marketing_consent === "true",
    credit_limit: str(f.credit_limit) || "0",
    payment_terms_days: optInt(f.payment_terms_days, "Payment terms", 0, 365) ?? 0,
    fleet_discount_pct: str(f.fleet_discount_pct) || "0",
    lpo_required: f.lpo_required === "on" || f.lpo_required === true,
    consolidated_invoice: f.consolidated_invoice === "on" || f.consolidated_invoice === true,
  };
  const level = (await c.query("SELECT 1 FROM lookup_value WHERE list = 'price_level' AND code = $1 AND active", [row.price_level])).rowCount;
  if (!level) throw invalid("Choose a price level from the list (Settings, Masters, Pick lists, price level).");
  if (row.peppol_id && !/^[0-9]{4}:[A-Za-z0-9.\-]{1,50}$/.test(String(row.peppol_id))) throw invalid("Peppol ID is the scheme and the ID, for example 0235:100234567800003.");
  for (const [k, list, lab] of [["licence_authority", "licence_authority", "Licence authority"], ["emirate", "emirate", "Emirate"]] as const)
    if (row[k] && !(await c.query("SELECT 1 FROM lookup_value WHERE list = $1 AND code = $2", [list, row[k]])).rowCount) throw invalid(`${lab}: choose from the list.`);
  if (row.id_type && !ctry.id_types.includes(row.id_type)) throw invalid(`ID type ${row.id_type} is not used for ${ctry.name}.`);
  if (!f.imported && row.id_number && !row.id_type) throw invalid("Choose the ID type for this ID number.", { field: "id_type" });
  if (!f.imported && row.id_type && !row.id_number) throw invalid("Enter the ID number, or leave the ID type empty.", { field: "id_number" });
  // An ID number saved before these checks (UAT data) is kept while it is not changed; scripts/check-data.ts lists them.
  const idUnchanged = before?.id_number && row.id_type === before.id_type && String(row.id_number) === String(before.id_number);
  if (row.id_number && row.id_type && !idUnchanged) {
    const lim = idRule(String(row.id_type));
    const raw = String(row.id_number).replace(/[\s-]/g, "");
    if (raw.length > lim.max || (lim.digits && !/^\d+$/.test(raw)) || (!lim.digits && !/^[A-Za-z0-9]+$/.test(raw)))
      throw invalid(`${row.id_type} number: ${lim.hint.toLowerCase()}.`, { field: "id_number" });
    const r = ruleForIdType(String(row.id_type));
    row.id_number = r ? fieldRule(r, raw, "id_number", r === "national_id" ? `${row.id_type} number` : defaultLabel(r)) : raw.toUpperCase();
  }
  if (!/^\d+(\.\d{1,2})?$/.test(String(row.credit_limit))) throw invalid("Credit limit must be an amount.");
  if (!/^\d+(\.\d{1,4})?$/.test(String(row.fleet_discount_pct)) || Number(row.fleet_discount_pct) > 100) throw invalid("Fleet discount must be between 0 and 100.");
  return row;
}

/**
 * Creates a customer. A mobile match returns the duplicates unless a reason is given
 * ("Save as new with reason", CV-08).
 */
export async function createCustomer(ctx: Ctx, f: CustomerInput): Promise<{ id?: string; duplicates?: Duplicate[] }> {
  assertCan(ctx, "customers", "create");
  return withTx(ctx, async (c) => {
    const row = await buildCustomer(c, f);
    const reason = optStr(f.duplicate_reason);
    const dups = await findDuplicates(c, { mobile: row.mobile as string });
    if (dups.length && !reason) return { duplicates: dups };
    row.duplicate_reason = dups.length ? reason : null;
    row.preferred_branch_id = ctx.currentBranchId;
    if (row.marketing_consent) { row.consent_at = new Date(); row.consent_channel = optStr(f.consent_channel) || "in_person"; }
    const cols = Object.keys(row);
    const r = await c.query(
      `INSERT INTO customer (${cols.join(",")}, created_by, updated_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}, $${cols.length + 1}, $${cols.length + 1}) RETURNING id`,
      [...cols.map((k) => row[k]), ctx.userId],
    );
    const id = r.rows[0].id;
    await c.query("INSERT INTO consent_log (customer_id, consent, channel, user_id) VALUES ($1,$2,$3,$4)", [id, row.marketing_consent, row.consent_channel ?? "in_person", ctx.userId]);
    await audit(c, ctx, "customer", id, "create", { mobile: row.mobile, duplicate_reason: row.duplicate_reason });
    return { id };
  });
}

export async function updateCustomer(ctx: Ctx, id: string, f: CustomerInput) {
  assertCan(ctx, "customers", "edit");
  return withTx(ctx, async (c) => {
    const cur = await c.query("SELECT * FROM customer WHERE id = $1 FOR UPDATE", [id]);
    if (!cur.rowCount) throw notFound("Customer");
    const before = cur.rows[0];
    if (Number(f.version) !== before.version) throw conflict();
    const row = await buildCustomer(c, f, before);
    if (row.mobile !== before.mobile) {
      const dups = await findDuplicates(c, { mobile: row.mobile as string, excludeCustomer: id });
      if (dups.length && !optStr(f.duplicate_reason)) return { duplicates: dups };
    }
    const changes = diff(before, row);
    const cols = Object.keys(row);
    await c.query(
      `UPDATE customer SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now(), updated_by = $${cols.length + 2}, version = version + 1 WHERE id = $1`,
      [id, ...cols.map((k) => row[k]), ctx.userId],
    );
    if (row.marketing_consent !== before.marketing_consent) {
      const ch = optStr(f.consent_channel) || "in_person";
      await c.query("UPDATE customer SET consent_at = now(), consent_channel = $2 WHERE id = $1", [id, ch]);
      await c.query("INSERT INTO consent_log (customer_id, consent, channel, user_id) VALUES ($1,$2,$3,$4)", [id, row.marketing_consent, ch, ctx.userId]);
    }
    await audit(c, ctx, "customer", id, "update", changes);
    return { id };
  });
}

// ---------- vehicles ----------

export async function plateKeyFor(c: PoolClient, registeredIn: string, code: string | null, number: string) {
  const t = await c.query("SELECT * FROM plate_template WHERE code = $1 AND active", [registeredIn]);
  if (!t.rowCount) throw invalid("Choose where the vehicle is registered.");
  const tpl = t.rows[0];
  const num = str(number).toUpperCase();
  if (!new RegExp(tpl.number_regex).test(num)) throw invalid(`Plate number is not valid for ${tpl.name}.`);
  const cd = code ? str(code).toUpperCase() : null;
  if (tpl.code_values?.length && (!cd || !tpl.code_values.includes(cd))) throw invalid(`Plate ${tpl.code_label ?? "code"} must be one of ${tpl.code_values.join(", ")} for ${tpl.name}.`);
  return { key: `${registeredIn}|${cd ?? ""}|${num}`, code: cd, number: num };
}

export async function createVehicle(ctx: Ctx, f: Record<string, unknown>): Promise<{ id?: string; duplicates?: Duplicate[] }> {
  assertCan(ctx, "customers", "create");
  return withTx(ctx, async (c) => {
    const owner = required(f.owner_customer_id, "Owner");
    if (!(await c.query("SELECT 1 FROM customer WHERE id = $1 AND active", [owner])).rowCount) throw invalid("Owner not found.");
    const plate = await plateKeyFor(c, required(f.registered_in, "Registered in"), required(f.plate_code, "Plate code"), required(f.plate_number, "Plate number"));
    const vin = normaliseVin(f.vin);
    const vinMissing = vin ? null : optStr(f.vin_missing_reason);
    if (!vin && !vinMissing) throw invalid("Enter the VIN, or tick VIN not available and give a reason.");
    const dups = await findDuplicates(c, { vin, plateKey: plate.key });
    // A duplicate VIN is always blocked; a plate match can be overridden with a reason.
    if (dups.some((d) => d.kind === "vin")) return { duplicates: dups.filter((d) => d.kind === "vin") };
    const reason = optStr(f.duplicate_reason);
    if (dups.length && !reason) return { duplicates: dups };
    const year = int(required(f.model_year, "Year"), "Year", 1950, new Date().getFullYear() + 1);
    const r = await c.query(
      `INSERT INTO vehicle (registered_in, plate_code, plate_number, vin, vin_missing_reason, make, model, model_year, engine, fuel, transmission, colour,
                            mulkiya_expiry, odometer, owner_customer_id, duplicate_reason, created_by, updated_by, insurance_company)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17,$18) RETURNING id`,
      [f.registered_in, plate.code, plate.number, vin, vinMissing, required(f.make, "Make"), required(f.model, "Model"), year, optStr(f.engine), optStr(f.fuel),
        optStr(f.transmission), optStr(f.colour), optIsoDate(f.mulkiya_expiry, "mulkiya_expiry", "Mulkiya expiry"), optOdometer(f.odometer, "Odometer", "odometer"), owner, dups.length ? reason : null, ctx.userId, optStr(f.insurance_company)],
    ).catch((e) => { if (e.code === "23505") throw invalid("A vehicle with this VIN already exists."); throw e; });
    await c.query("INSERT INTO vehicle_customer (vehicle_id, customer_id, relation) VALUES ($1,$2,'owner')", [r.rows[0].id, owner]);
    await audit(c, ctx, "vehicle", r.rows[0].id, "create", { plate: plate.key, vin, vin_scanned: vin ? f.vin_scanned === "1" : undefined });
    return { id: r.rows[0].id };
  });
}

/** Vehicle with service history from every branch; prices only for the caller's branches (BR-04). */
export async function getVehicle(ctx: Ctx, id: string) {
  assertCan(ctx, "customers", "view");
  return withTx(ctx, async (c) => {
    const v = await c.query("SELECT v.*, c.customer_type, c.title, c.first_name, c.last_name, c.company_name, c.mobile FROM vehicle v JOIN customer c ON c.id = v.owner_customer_id WHERE v.id = $1", [id]);
    if (!v.rowCount) throw notFound("Vehicle");
    const hist = (await c.query("SELECT * FROM vehicle_history($1)", [id])).rows
      .map((h) => (h.amount !== null && !canSee(ctx, "selling_price") ? { ...h, amount: null } : h));
    const deferred = (await c.query("SELECT d.*, j.doc_no FROM deferred_work d JOIN job_card j ON j.id = d.job_card_id WHERE d.vehicle_id = $1 AND d.status = 'open'", [id])).rows;
    return { vehicle: v.rows[0], history: hist, deferred };
  });
}

/** CV-03: add an approved driver to a corporate or government account. */
export async function addDriver(ctx: Ctx, customerId: string, f: Record<string, unknown>) {
  assertCan(ctx, "customers", "edit");
  return withTx(ctx, async (c) => {
    const cu = (await c.query("SELECT customer_type, country_code FROM customer WHERE id = $1 AND active", [customerId])).rows[0];
    if (!cu) throw notFound("Customer");
    if (cu.customer_type === "individual") throw invalid("Approved drivers are kept for company and government accounts.");
    const name = required(f.name, "Driver name");
    let mobile: string | null = null;
    if (str(f.mobile)) {
      const ctry = (await c.query("SELECT dial_code, mobile_regex, name FROM country WHERE code = $1", [cu.country_code ?? "AE"])).rows[0];
      mobile = ctry ? normaliseMobile(f.mobile, ctry) : str(f.mobile);
    }
    const dup = await c.query("SELECT 1 FROM customer_driver WHERE customer_id = $1 AND active AND lower(name) = lower($2)", [customerId, name]);
    if (dup.rowCount) throw invalid(`${name} is already on the approved drivers list.`);
    const id = (await c.query("INSERT INTO customer_driver (customer_id, name, mobile, licence_no, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [customerId, name, mobile, optStr(f.licence_no), ctx.userId])).rows[0].id;
    await audit(c, ctx, "customer", customerId, "driver_added", { name, mobile, licence_no: optStr(f.licence_no) });
    return id as string;
  });
}

/** Takes a driver off the approved list (or puts them back). */
/**
 * Client, 7 Dec: a customer is made inactive (kept with all their history, but no longer offered for new work) or active again.
 * A merged customer stays inactive: their records are on the customer they were merged into.
 */
export async function setCustomerActive(ctx: Ctx, id: string, active: boolean) {
  assertCan(ctx, "customers", "edit");
  return withTx(ctx, async (c) => {
    const cu = (await c.query("SELECT id, active, is_walk_in, merged_into FROM customer WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!cu) throw notFound("Customer");
    if (cu.is_walk_in) throw invalid("The walk-in customer is always active.");
    if (active && cu.merged_into) throw invalid("This customer was merged into another one and stays inactive.");
    if (cu.active === active) return;
    await c.query("UPDATE customer SET active = $2, version = version + 1 WHERE id = $1", [id, active]);
    await audit(c, ctx, "customer", id, active ? "activate" : "deactivate", { active: [!active, active] });
  });
}

export async function setDriverActive(ctx: Ctx, driverId: string, active: boolean) {
  assertCan(ctx, "customers", "edit");
  return withTx(ctx, async (c) => {
    const d = (await c.query("UPDATE customer_driver SET active = $2 WHERE id = $1 RETURNING customer_id, name", [driverId, active])).rows[0];
    if (!d) throw notFound("Driver");
    await audit(c, ctx, "customer", d.customer_id, active ? "driver_restored" : "driver_removed", { name: d.name });
    return d.customer_id as string;
  });
}

// ---------- merge (client, 7 Dec) ----------
/** Tables whose rows simply move to the customer that is kept. Journal lines and the consent log are append-only (see below). */
// Refunds and voucher lines are append-only records: they stay under the duplicate (its page points to the customer
// kept), and their effect on the ledger moves with the merge journal below.
const MERGE_MOVE: [string, string][] = [
  ["complaint_case", "customer_id"], ["credit_note", "customer_id"], ["customer_advance", "customer_id"], ["customer_contact", "customer_id"],
  ["customer_driver", "customer_id"], ["enquiry", "customer_id"], ["job_card", "customer_id"],
  ["message_log", "customer_id"], ["opening_item", "customer_id"], ["part_serial", "customer_id"], ["receipt", "customer_id"],
  ["sales_invoice", "customer_id"], ["sales_order", "customer_id"], ["vehicle", "owner_customer_id"],
];
const isAdminCtx = (ctx: Ctx) => ctx.grants.some((g) => g.isAdmin);

/** What a merge would move, for the confirmation on the screen. */
export async function mergePreview(ctx: Ctx, fromId: string, intoId: string) {
  return withTx(ctx, async (c) => {
    const [from, into] = await Promise.all([fromId, intoId].map(async (id) => (await c.query("SELECT * FROM customer WHERE id = $1", [id])).rows[0]));
    if (!from || !into) throw notFound("Customer");
    const counts: Record<string, number> = {};
    for (const [t, col] of MERGE_MOVE) counts[t] = Number((await c.query(`SELECT count(*) n FROM ${t} WHERE ${col} = $1`, [fromId])).rows[0].n);
    return { from, into, counts };
  });
}

/**
 * Merges the duplicate customer `fromId` into `intoId` (Admin only; it cannot be undone):
 * - vehicles, enquiries, job cards, invoices, receipts, credit notes, advances, sales orders and the rest move to the customer kept;
 * - the duplicate's ledger balance moves with a journal ("Customer merge") per branch and account, since posted entries never change;
 * - the duplicate is deactivated and marked "merged into" the one kept; both are audited.
 */
export async function mergeCustomers(ctx: Ctx, fromId: string, intoId: string, reason: unknown) {
  assertCan(ctx, "customers", "edit");
  if (!isAdminCtx(ctx)) throw forbidden("Only the Admin can merge customers.");
  const why = required(reason, "Reason for the merge");
  if (!fromId || !intoId || fromId === intoId) throw invalid("Choose the other customer to merge with.");
  return withTx(ctx, async (c) => {
    const rows = (await c.query("SELECT * FROM customer WHERE id = ANY($1) FOR UPDATE", [[fromId, intoId]])).rows;
    const from = rows.find((r) => r.id === fromId), into = rows.find((r) => r.id === intoId);
    if (!from || !into) throw notFound("Customer");
    if (from.merged_into) throw invalid("This customer was already merged into another one.");
    if (into.merged_into || !into.active) throw invalid("The customer to keep is inactive or merged; choose an active customer.");
    if (from.is_walk_in || into.is_walk_in) throw invalid("The walk-in customer cannot be merged.");
    const archived = (await c.query(
      `SELECT 1 FROM archive_member a WHERE (a.tbl = 'sales_invoice' AND a.row_id IN (SELECT id::text FROM sales_invoice WHERE customer_id = $1))
          OR (a.tbl = 'receipt' AND a.row_id IN (SELECT id::text FROM receipt WHERE customer_id = $1))
          OR (a.tbl = 'job_card' AND a.row_id IN (SELECT id::text FROM job_card WHERE customer_id = $1)) LIMIT 1`, [fromId])).rowCount;
    if (archived) throw invalid("Some of this customer's documents are archived (read only), so it cannot be merged.");
    // A vehicle linked to both keeps one link.
    await c.query("DELETE FROM vehicle_customer WHERE customer_id = $1 AND vehicle_id IN (SELECT vehicle_id FROM vehicle_customer WHERE customer_id = $2)", [fromId, intoId]);
    await c.query("UPDATE vehicle_customer SET customer_id = $2 WHERE customer_id = $1", [fromId, intoId]);
    const moved: Record<string, number> = {};
    for (const [t, col] of MERGE_MOVE) {
      const n = (await c.query(`UPDATE ${t} SET ${col} = $2 WHERE ${col} = $1`, [fromId, intoId])).rowCount ?? 0;
      if (n) moved[t] = n;
    }
    // The ledger balance: posted lines never change, so a journal moves each balance to the customer kept.
    const bal = (await c.query(
      `SELECT branch_id, account_id, sum(debit) - sum(credit) net FROM journal_line WHERE customer_id = $1 GROUP BY 1, 2 HAVING sum(debit) <> sum(credit)`, [fromId])).rows;
    const date = (await c.query("SELECT (now() AT TIME ZONE 'Asia/Dubai')::date::text d")).rows[0].d;
    const journals: string[] = [];
    if (bal.length) {
      const { assertOpenPeriod } = await import("./accounting");
      await assertOpenPeriod(c, date);
      const { postJournal } = await import("./ledger");
      for (const b of [...new Set(bal.map((x) => x.branch_id as string))]) {
        const lines = bal.filter((x) => x.branch_id === b).flatMap((x) => {
          const n = Number(x.net), amt = Math.abs(n).toFixed(2);
          return n > 0 ? [{ accountId: x.account_id, debit: amt, customerId: intoId }, { accountId: x.account_id, credit: amt, customerId: fromId }]
                       : [{ accountId: x.account_id, credit: amt, customerId: intoId }, { accountId: x.account_id, debit: amt, customerId: fromId }];
        });
        const j = await postJournal(c, ctx, { branchId: b, date, sourceType: "customer_merge", sourceId: intoId,
          narration: `Customer merge: ${from.customer_no ?? ""} ${displayName(from)} into ${into.customer_no ?? ""} ${displayName(into)}`, lines });
        if (j) journals.push(j.docNo);
      }
    }
    await c.query("UPDATE customer SET active = false, merged_into = $2, merged_at = now(), version = version + 1 WHERE id = $1", [fromId, intoId]);
    await audit(c, ctx, "customer", fromId, "merge", { into: intoId, into_no: into.customer_no, reason: why, moved, journals });
    await audit(c, ctx, "customer", intoId, "merged_in", { from: fromId, from_no: from.customer_no, reason: why, moved, journals });
    return { moved, journals, into: intoId };
  });
}

/** The customer to keep in a merge, by customer no. or mobile (client, 7 Dec). */
export async function findCustomerForMerge(ctx: Ctx, key: string, notId: string) {
  return withTx(ctx, async (c) => {
    const k = key.trim();
    let r = (await c.query("SELECT id, active FROM customer WHERE upper(customer_no) = upper($1) AND id <> $2", [k, notId])).rows;
    if (!r.length) {
      const digits = k.replace(/\D/g, "");
      if (digits.length >= 7) r = (await c.query("SELECT id, active FROM customer WHERE right(regexp_replace(mobile, '\\D', '', 'g'), 9) = right($1, 9) AND id <> $2 AND active", [digits, notId])).rows;
    }
    if (!r.length) throw invalid(`No other customer with the customer no. or mobile "${k}".`);
    if (r.length > 1) throw invalid("More than one customer has this mobile; enter the customer no. instead.");
    return r[0] as { id: string };
  });
}
