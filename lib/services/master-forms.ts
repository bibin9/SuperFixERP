import { Ctx, Screen, assertCan, canAnywhere } from "../access";
import { withTx } from "../db";
import { AppError, invalid, notFound } from "../errors";
import { audit, diff } from "./audit";
import { parseDec } from "../money";
import { keptRule } from "../validate";
import type { RuleName } from "../rules";
import { GROUP_NATURE, type Nature } from "../account-groups";

/**
 * Master forms (FSD v0.10, section 3.10): every list of business values that the system uses has an
 * add, edit and deactivate screen. Records are never deleted; a deactivated record stays on old
 * documents and is no longer offered for new ones. Every change is written to the audit log.
 * The registry below is the single place a new master is declared. Table and column names come
 * only from this registry, never from the request.
 */

export type MField = {
  name: string; label: string;
  type: "text" | "number" | "bool" | "textarea" | "select" | "list" | "date" | "time";
  required?: boolean; pattern?: string; dp?: number; min?: number; max?: number; hint?: string;
  /** A shared field rule (lib/rules.ts): checked and cleaned up the same way on the screen and here. */
  rule?: RuleName;
  /** select options: from an admin list (lookup_value), from fixed system values, or from SQL returning (value, label). */
  lookup?: string; values?: [string, string][]; sql?: string;
  /**
   * A dropdown whose value is the name itself, from the pick list named here (client, 4 Dec: brand, account group).
   * Its "+ Add new" adds to that pick list, and a name not in the list yet (an older record, a Tally import) is added to it.
   */
  addList?: string;
  /**
   * Shown on the form only while another field holds one of these values (client, 7 Dec: an item's fields change with
   * Inventory or Non-inventory). A hidden field keeps its value; it is only out of the way.
   */
  showFor?: { field: string; values: string[] };
};
/** The type and sub-type a group gives an account: Tally's fixed groups, else what the accounts in it mostly are. */
export async function groupNature(c: import("pg").PoolClient, group: string): Promise<Nature | null> {
  if (GROUP_NATURE[group]) return GROUP_NATURE[group];
  const r = (await c.query(`SELECT account_type FROM account WHERE account_group = $1 GROUP BY account_type ORDER BY count(*) DESC LIMIT 1`, [group])).rows[0];
  return r ? { type: r.account_type, sub: "normal" } : null;
}
/** Every group's nature, for the screen to fill in Type and Sub-type when a group is picked. */
export async function groupNatures(ctx: Ctx): Promise<Record<string, Nature>> {
  return withTx(ctx, async (c) => {
    const out: Record<string, Nature> = {};
    for (const r of (await c.query("SELECT name_en FROM lookup_value WHERE list = 'account_group' AND active")).rows) { const n = await groupNature(c, r.name_en); if (n) out[r.name_en] = n; }
    return out;
  });
}
/** Options of a dropdown kept as names in a pick list (see MField.addList). */
const namesOf = (list: string) => `SELECT name_en, name_en FROM lookup_value WHERE list = '${list}' AND active ORDER BY sort, name_en`;
export type MDef = {
  key: string; title: string; group: string; table: string; note: string;
  pk: string[]; autoId?: boolean; hasActive: boolean; noCreate?: boolean; order: string; fields: MField[];
  /** Permission module that guards this master (default settings). HR masters are kept by HR. */
  module?: string;
};

const TAX = "SELECT code, code || ' · ' || name FROM tax_code WHERE active ORDER BY code";

export const MASTERS: MDef[] = [
  { key: "services", title: "Services and labour rates", group: "Front office", table: "service", pk: ["id"], autoId: true, hasActive: true, order: "code",
    note: "Labour operations with standard time and labour rate. A job line copies these when it is added; later changes do not alter open work.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Z0-9\\-]{2,20}$", hint: "Capitals, digits and dashes" },
      { name: "name_en", label: "Name (English)", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "category", label: "Category", type: "select", lookup: "service_category", required: true },
      { name: "standard_hours", label: "Standard hours", type: "number", dp: 4, min: 0, required: true },
      { name: "labour_rate", label: "Price (AED, before VAT)", type: "number", dp: 2, min: 0, required: true },
      { name: "is_quick", label: "Quick service", type: "bool" }, { name: "vat_code", label: "Tax code", type: "select", sql: TAX, required: true },
    ] },
  { key: "complaints", title: "Customer complaints", group: "Front office", table: "customer_complaint", pk: ["id"], autoId: true, hasActive: true, order: "group_name, sort, name_en",
    note: "The list of complaints picked at check-in and on enquiries. A suggested service is offered for the quotation. Reports count jobs by complaint.",
    fields: [
      { name: "group_name", label: "Group", type: "text", required: true, hint: "For example Brakes, A/C, Engine" },
      { name: "name_en", label: "Complaint (English)", type: "text", required: true }, { name: "name_ar", label: "Complaint (Arabic)", type: "text" },
      { name: "service_id", label: "Suggested service", type: "select", sql: "SELECT id::text, code || ' · ' || name_en FROM service WHERE active ORDER BY code" },
      { name: "sort", label: "Order in the list", type: "number", dp: 0, min: 0 },
    ] },
  { key: "complaint-parts", title: "Standard parts for a complaint", group: "Front office", table: "complaint_part", pk: ["id"], autoId: true, hasActive: true, order: "complaint_id, item_id",
    note: "Picking a complaint on the quotation adds its suggested service (set on the complaint) and these parts, each marked as for that complaint. The advisor can change or remove them.",
    fields: [
      { name: "complaint_id", label: "Complaint", type: "select", required: true, sql: "SELECT id::text, group_name || ' · ' || name_en FROM customer_complaint WHERE active ORDER BY group_name, sort, name_en" },
      { name: "item_id", label: "Part", type: "select", required: true, sql: "SELECT id::text, part_no || ' · ' || description FROM item WHERE active ORDER BY part_no" },
      { name: "qty", label: "Quantity", type: "number", required: true, dp: 3, min: 0.001 },
    ] },
  { key: "items", title: "Parts and items", group: "Stock", table: "item", pk: ["id"], autoId: true, hasActive: true, order: "part_no",
    note: "Item master shared by all branches. Cost is kept per branch by the stock ledger and is not edited here.",
    fields: [
      { name: "part_no", label: "Part no.", type: "text", required: true }, { name: "description", label: "Description", type: "text", required: true },
      { name: "name_ar", label: "Name (Arabic)", type: "text" }, { name: "brand", label: "Brand", type: "select", sql: namesOf("item_brand"), addList: "item_brand", hint: "Pick the brand, or add a new one with + Add new" },
      { name: "category", label: "Category", type: "select", lookup: "item_category", required: true },
      { name: "uom", label: "Unit", type: "select", lookup: "uom", required: true },
      { name: "list_price", label: "List price (AED, before VAT)", type: "number", dp: 2, min: 0, required: true },
      { name: "vat_code", label: "Tax code", type: "select", sql: TAX, required: true },
      { name: "item_type", label: "Item type", type: "select", required: true, values: [["stock", "Stock item"], ["consumable", "Consumable"], ["non_stock", "Non-stock"], ["service", "Service item"]] },
      { name: "expense_account_id", label: "Expense account", type: "select", sql: "SELECT id::text, code || ' · ' || name FROM account WHERE active AND account_type = 'expense' ORDER BY code", hint: "Non-inventory: the account its purchases are charged to. Empty: general expense (or the job's cost when bought for a job)", showFor: { field: "item_type", values: ["non_stock", "service"] } },
      { name: "preferred_supplier_id", label: "Preferred supplier", type: "select", sql: "SELECT id::text, code || ' · ' || name_en FROM supplier WHERE active ORDER BY code", hint: "Used when a back order raises a purchase order" },
      { name: "barcode", label: "Barcode", type: "text", pattern: "^[A-Za-z0-9.\\-]{3,40}$", hint: "What the scanner reads: letters, digits, dots and dashes. Each barcode belongs to one part only" },
      { name: "oem_part_no", label: "OEM part no.", type: "text", hint: "The car maker's number for this part", showFor: { field: "item_type", values: ["stock", "consumable"] } },
      { name: "alt_part_nos", label: "Aftermarket and other part nos.", type: "text", hint: "Separate with commas, for example Bosch 0986AF0123, Mann C 1780", showFor: { field: "item_type", values: ["stock", "consumable"] } },
      { name: "tyre_size", label: "Tyre size", type: "text", pattern: "^[0-9]{3}/[0-9]{2}Z?R[0-9]{2}(\\.5)?C?$", hint: "Tyres only, for example 265/65R17", showFor: { field: "item_type", values: ["stock", "consumable"] } },
      { name: "load_index", label: "Load index", type: "text", pattern: "^[0-9]{2,3}(/[0-9]{2,3})?$", hint: "Tyres only, for example 112", showFor: { field: "item_type", values: ["stock", "consumable"] } },
      { name: "speed_index", label: "Speed rating", type: "text", pattern: "^[A-Z]{1,2}$", hint: "Tyres only, for example S, H, V", showFor: { field: "item_type", values: ["stock", "consumable"] } },
      { name: "warranty_months", label: "Warranty (months)", type: "number", dp: 0, min: 0, max: 120, hint: "Batteries and tyres: the serial number is recorded when fitted", showFor: { field: "item_type", values: ["stock", "consumable"] } },
      { name: "fits_vehicles", label: "Fits vehicles", type: "textarea", hint: "Makes, models and years, for example Toyota Corolla 2014-2019, Toyota Yaris 2016-2020", showFor: { field: "item_type", values: ["stock", "consumable"] } },
    ] },
  { key: "price-lists", title: "Price lists by price level", group: "Stock", table: "price_list_line", pk: ["id"], autoId: true, hasActive: true, order: "price_level, item_id",
    note: "Selling price of an item for a price level (retail, trade, fleet and any level added under Pick lists). Without a line here the item's list price is used.",
    fields: [
      { name: "price_level", label: "Price level", type: "select", lookup: "price_level", required: true },
      { name: "item_id", label: "Item", type: "select", required: true, sql: "SELECT id::text, part_no || ' · ' || description FROM item WHERE active ORDER BY part_no" },
      { name: "price", label: "Price (AED, before VAT)", type: "number", dp: 2, min: 0, required: true },
      { name: "min_price", label: "Minimum price (AED)", type: "number", dp: 2, min: 0 },
      { name: "valid_from", label: "Valid from (YYYY-MM-DD)", type: "text", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      { name: "valid_to", label: "Valid to (YYYY-MM-DD)", type: "text", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
    ] },
  { key: "suppliers", title: "Suppliers", group: "Stock", table: "supplier", pk: ["id"], autoId: true, hasActive: true, order: "code",
    note: "Suppliers for purchase orders and bills. A supplier with a TRN can be charged VAT; a supplier without one cannot.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Z0-9\\-]{2,20}$", hint: "Capitals, digits and dashes" },
      { name: "name_en", label: "Name (English)", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "trn", label: "TRN", type: "text", rule: "trn", hint: "15 digits starting 100" },
      { name: "trade_licence", label: "Trade licence", type: "text" },
      { name: "country_code", label: "Country", type: "select", required: true, sql: "SELECT code, name FROM country WHERE active ORDER BY name" },
      { name: "phone", label: "Phone", type: "text", rule: "phone" }, { name: "email", label: "Email", type: "text", rule: "email" },
      { name: "payment_terms_days", label: "Payment terms", type: "select", required: true, sql: "SELECT days::text, name FROM payment_term WHERE active ORDER BY days" },
      { name: "credit_limit", label: "Credit limit (AED)", type: "number", dp: 2, min: 0, required: true },
      { name: "iban", label: "IBAN", type: "text", rule: "iban", hint: "AE followed by 21 digits" }, { name: "brands", label: "Brands supplied", type: "text" },
    ] },
  { key: "tax-codes", title: "Tax codes and VAT rates", group: "Accounts", table: "tax_code", pk: ["code"], hasActive: true, order: "code",
    note: "VAT rate as a fraction (0.05 = 5%). A quotation or invoice keeps the rate it was made with.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Z]{1,4}$" }, { name: "name", label: "Name", type: "text", required: true },
      { name: "rate", label: "Rate (fraction)", type: "number", dp: 4, min: 0, max: 1, required: true }, { name: "vat201_box", label: "VAT 201 box", type: "text" },
    ] },
  { key: "payment-methods", title: "Payment methods", group: "Accounts", table: "payment_method", pk: ["code"], hasActive: true, order: "sort, name",
    note: "Methods offered when taking a payment. Each one posts to the account set for its posting event. Payments are recorded by staff; no gateway is called.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[a-z0-9_]{2,30}$" }, { name: "name", label: "Name", type: "text", required: true },
      { name: "posting_event", label: "Posting event (debit)", type: "select", required: true, sql: "SELECT event_key, event_key FROM account_mapping ORDER BY event_key" },
      { name: "needs_reference", label: "Reference required", type: "bool" }, { name: "sort", label: "Order", type: "number", dp: 0, min: 0 },
    ] },
  { key: "lists", title: "Pick lists", group: "General", table: "lookup_value", pk: ["list", "code"], hasActive: true, order: "list, sort, name_en",
    note: "Enquiry sources, lost reasons, delay reasons, bay types, item categories, units and service categories.",
    fields: [
      { name: "list", label: "List", type: "select", required: true, sql: "SELECT DISTINCT list, list FROM lookup_value ORDER BY 1" },
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Za-z0-9_]{1,40}$" },
      { name: "name_en", label: "Name (English)", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "sort", label: "Order", type: "number", dp: 0, min: 0 },
    ] },
  { key: "titles", title: "Customer titles", group: "Front office", table: "customer_title", pk: ["code"], hasActive: true, order: "name_en",
    note: "Titles used on quotations, invoices and messages.",
    fields: [{ name: "code", label: "Code", type: "text", required: true }, { name: "name_en", label: "Title (English)", type: "text", required: true }, { name: "name_ar", label: "Title (Arabic)", type: "text" }] },
  { key: "countries", title: "Countries, phone formats and ID types", group: "Front office", table: "country", pk: ["code"], hasActive: true, order: "name",
    note: "Choosing the country on a customer sets the dialling code, the mobile check and the ID types.",
    fields: [
      { name: "code", label: "ISO code", type: "text", required: true, pattern: "^[A-Z]{2}$" }, { name: "name", label: "Name", type: "text", required: true },
      { name: "dial_code", label: "Dialling code", type: "text", required: true, pattern: "^\\+[0-9]{1,4}$" },
      { name: "mobile_regex", label: "Mobile pattern (national number)", type: "text", required: true },
      { name: "id_types", label: "ID types (comma separated)", type: "list", required: true },
    ] },
  { key: "plates", title: "Plate set-up per emirate and country", group: "Front office", table: "plate_template", pk: ["code"], hasActive: true, order: "country_code, name",
    note: "Plate parts per place of registration.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true }, { name: "name", label: "Name", type: "text", required: true },
      { name: "country_code", label: "Country", type: "select", required: true, sql: "SELECT code, name FROM country WHERE active ORDER BY name" },
      { name: "code_label", label: "Plate code label", type: "text" }, { name: "code_values", label: "Plate codes (comma separated)", type: "list" },
      { name: "number_regex", label: "Plate number pattern", type: "text", required: true },
    ] },
  { key: "message-templates", title: "Message templates", group: "Front office", table: "message_template", pk: ["id"], autoId: true, hasActive: true, order: "event, language",
    note: "Text for the WhatsApp messages staff send themselves. Placeholders: {title} {name} {plate} {job_no} {doc_no} {amount} {link} {branch}.",
    fields: [
      { name: "event", label: "Event", type: "select", required: true,
        values: [["enquiry_reply", "Reply to enquiry"], ["quotation_for_approval", "Quotation for approval"], ["extra_work_for_approval", "Extra work for approval"], ["approved", "Work approved"], ["car_ready", "Car ready"], ["invoice", "Invoice"], ["service_due", "Service due"], ["feedback", "Feedback request"]] },
      { name: "language", label: "Language", type: "select", required: true, values: [["en", "English"], ["ar", "Arabic"]] },
      { name: "body", label: "Text", type: "textarea", required: true },
    ] },
  { key: "vehicle-makes", title: "Vehicle makes", group: "Front office", table: "vehicle_make", pk: ["id"], autoId: true, hasActive: true, order: "sort, name",
    note: "The makes offered when a car is added. The car keeps the name picked, so renaming a make does not change old cars.",
    fields: [{ name: "name", label: "Make", type: "text", required: true }, { name: "sort", label: "Order in the list", type: "number", dp: 0, min: 0 }] },
  { key: "vehicle-models", title: "Vehicle models", group: "Front office", table: "vehicle_model", pk: ["id"], autoId: true, hasActive: true, order: "make_id, name",
    note: "The models of each make. Picking a make on a car shows only its models.",
    fields: [
      { name: "make_id", label: "Make", type: "select", required: true, sql: "SELECT id::text, name FROM vehicle_make WHERE active ORDER BY sort, name" },
      { name: "name", label: "Model", type: "text", required: true },
    ] },
  { key: "vehicle-colours", title: "Vehicle colours", group: "Front office", table: "vehicle_colour", pk: ["id"], autoId: true, hasActive: true, order: "sort, name",
    note: "Colours offered on the car and at check-in.",
    fields: [{ name: "name", label: "Colour", type: "text", required: true }, { name: "name_ar", label: "Colour (Arabic)", type: "text" }, { name: "sort", label: "Order in the list", type: "number", dp: 0, min: 0 }] },
  { key: "insurance-companies", title: "Insurance companies", group: "Front office", table: "insurance_company", pk: ["id"], autoId: true, hasActive: true, order: "name",
    note: "The car's insurer, picked on the car.",
    fields: [{ name: "name", label: "Company", type: "text", required: true }, { name: "phone", label: "Phone", type: "text" }, { name: "email", label: "Email", type: "text" }] },
  { key: "skills", title: "Technician skills", group: "Workshop", table: "skill", pk: ["id"], autoId: true, hasActive: true, order: "name",
    note: "Skills such as A/C, electrical, body and paint. Give each technician their skills under Skills per technician.",
    fields: [{ name: "name", label: "Skill", type: "text", required: true }] },
  { key: "technician-skills", title: "Skills per technician", group: "Workshop", table: "technician_skill", pk: ["id"], autoId: true, hasActive: true, order: "user_id, skill_id",
    note: "What each technician can do. Shown beside their name when a technician is chosen for a job line.",
    fields: [
      { name: "user_id", label: "Technician", type: "select", required: true,
        sql: "SELECT DISTINCT u.id::text, u.full_name FROM app_user u JOIN user_branch_role ubr ON ubr.user_id = u.id JOIN role r ON r.id = ubr.role_id WHERE r.code IN ('technician','foreman') AND u.status = 'active' ORDER BY 2" },
      { name: "skill_id", label: "Skill", type: "select", required: true, sql: "SELECT id::text, name FROM skill WHERE active ORDER BY name" },
    ] },
  { key: "payment-terms", title: "Payment terms", group: "Accounts", table: "payment_term", pk: ["id"], autoId: true, hasActive: true, order: "days",
    note: "Credit terms offered on customers and suppliers, for example Cash, 30 days, 60 days.",
    fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "days", label: "Days", type: "number", dp: 0, min: 0, max: 365, required: true }] },
  { key: "bays", title: "Bays", group: "Workshop", table: "bay", pk: ["id"], autoId: true, hasActive: true, order: "branch_id, code",
    note: "Workshop bays per branch.",
    fields: [
      { name: "branch_id", label: "Branch", type: "select", required: true, sql: "SELECT id::text, code || ' · ' || name_en FROM branch WHERE active ORDER BY code" },
      { name: "code", label: "Bay", type: "text", required: true }, { name: "bay_type", label: "Type", type: "select", lookup: "bay_type", required: true },
      { name: "capacity_hours", label: "Hours a day", type: "number", required: true, dp: 2, min: 0.5, max: 24, hint: "Booking calendar warns when bookings and planned work go over this" },
    ] },
  { key: "technician-capacity", title: "Technician capacity", group: "Workshop", table: "technician_capacity", pk: ["id"], autoId: true, hasActive: true, order: "user_id",
    note: "Hours each technician can be booked for in a day. Technicians without a row use the default in Admin, Settings (hours a technician can be booked for in a day).",
    fields: [
      { name: "user_id", label: "Technician", type: "select", required: true,
        sql: "SELECT DISTINCT u.id::text, u.full_name FROM app_user u JOIN user_branch_role ubr ON ubr.user_id = u.id JOIN role r ON r.id = ubr.role_id WHERE r.code IN ('technician','foreman') AND u.status = 'active' ORDER BY 2" },
      { name: "daily_hours", label: "Hours a day", type: "number", required: true, dp: 2, min: 0.5, max: 24 },
      { name: "note", label: "Note", type: "text" },
    ] },
  { key: "accounts", title: "Chart of accounts", group: "Accounts", table: "account", pk: ["id"], autoId: true, hasActive: true, order: "code",
    note: "Ledger accounts with Tally-style groups.",
    fields: [
      // Client, 4 Dec: the code is optional (left empty, the next free number of the account's type is given) and the
      // group is picked from a list (Tally's groups and every group already used), with + Add new for another.
      { name: "code", label: "Code", type: "text", pattern: "^[0-9]{3,8}$", hint: "3 to 8 digits. Leave empty to get the next free number for the type" }, { name: "name", label: "Name", type: "text", required: true },
      { name: "account_group", label: "Group", type: "select", required: true, sql: namesOf("account_group"), addList: "account_group" },
      { name: "account_type", label: "Type", type: "select", hint: "Filled in from the group", values: [["asset", "Asset"], ["liability", "Liability"], ["equity", "Equity"], ["income", "Income"], ["expense", "Expense"]] },
      { name: "sub_type", label: "Sub-type", type: "select", hint: "The account's role: Cash and Bank show on payment screens, Receivable and Payable are the customer and supplier control accounts, VAT feeds the VAT return; anything else is Normal",
        values: [["normal", "Normal"], ["cash", "Cash"], ["bank", "Bank"], ["receivable", "Receivable"], ["payable", "Payable"], ["vat_output", "VAT output"], ["vat_input", "VAT input"], ["stock", "Stock"]] },
      { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "party_type", label: "Needs a party on every entry", type: "select", values: [["customer", "Customer"], ["supplier", "Supplier"]], hint: "Set for receivable and payable control ledgers" },
    ] },
  { key: "bank-accounts", title: "Bank accounts", group: "Accounts", table: "bank_account", pk: ["id"], autoId: true, hasActive: true, order: "name",
    note: "Bank accounts for payments, card settlements and statement reconciliation. Each one posts to its own bank ledger.",
    fields: [
      { name: "name", label: "Name", type: "text", required: true }, { name: "bank_name", label: "Bank", type: "text", required: true },
      { name: "account_no", label: "Account no.", type: "text" }, { name: "iban", label: "IBAN", type: "text", rule: "iban", hint: "AE followed by 21 digits" },
      { name: "currency", label: "Currency", type: "text", required: true, pattern: "^[A-Z]{3}$" },
      { name: "account_id", label: "Bank ledger", type: "select", required: true, sql: "SELECT id::text, code || ' · ' || name FROM account WHERE active AND sub_type = 'bank' ORDER BY code" },
    ] },
  { key: "posting", title: "Posting rules (account mapping)", group: "Accounts", table: "account_mapping", pk: ["event_key"], hasActive: false, noCreate: true, order: "event_key",
    note: "Which account each business event posts to. Events are fixed by the system; the account is yours to choose.",
    fields: [
      { name: "event_key", label: "Event", type: "text", required: true },
      { name: "account_id", label: "Account", type: "select", required: true, sql: "SELECT id::text, code || ' · ' || name FROM account WHERE active ORDER BY code" },
      { name: "description", label: "Description", type: "text" },
    ] },
  // Phase 5: HR and payroll masters (FSD 4.10 to 4.14). Kept by HR (module hr), not only by the administrator.
  { key: "departments", title: "Departments", group: "HR and payroll", module: "hr", table: "department", pk: ["id"], autoId: true, hasActive: true, order: "code",
    note: "Departments for the employee file, the org chart and payroll reports.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Z0-9\\-]{2,20}$", hint: "Capital letters, digits or -, 2 to 20" },
      { name: "name_en", label: "Name", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "head_employee_id", label: "Head of department", type: "select", sql: "SELECT id::text, emp_no || ' · ' || first_name || ' ' || last_name FROM employee WHERE status = 'active' ORDER BY first_name" },
    ] },
  { key: "designations", title: "Designations", group: "HR and payroll", module: "hr", table: "designation", pk: ["id"], autoId: true, hasActive: true, order: "code",
    note: "Job titles printed on letters and the WPS file. Login role: the login each employee with this job title gets automatically (Admin is never given automatically).",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Z0-9\\-]{2,20}$", hint: "Capital letters, digits or -, 2 to 20" },
      { name: "name_en", label: "Name", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "login_role", label: "Login role", type: "select", required: true,
        values: [["technician", "Technician"], ["branch_user", "Branch user"], ["procurement", "Procurement (head office)"], ["none", "No login"]] },
    ] },
  { key: "wps-agents", title: "WPS agents (banks and exchange houses)", group: "HR and payroll", module: "hr", table: "wps_agent", pk: ["id"], autoId: true, hasActive: true, order: "code",
    note: "The bank or exchange house that pays each employee. One salary file (SIF) is made per agent.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Z0-9\\-]{2,20}$", hint: "Capital letters, digits or -, 2 to 20" },
      { name: "name", label: "Name", type: "text", required: true },
      { name: "routing_code", label: "Routing code", type: "text", required: true, pattern: "^[0-9]{9}$", hint: "9 digits, from the bank" },
    ] },
  { key: "shifts", title: "Shifts", group: "HR and payroll", module: "hr", table: "shift", pk: ["id"], autoId: true, hasActive: true, order: "code",
    note: "Working hours used by the roster and attendance (late and early marks after the grace minutes).",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[A-Z0-9\\-]{1,20}$", hint: "Capital letters, digits or -" },
      { name: "name", label: "Name", type: "text", required: true },
      { name: "start_time", label: "Starts", type: "time", required: true }, { name: "end_time", label: "Ends", type: "time", required: true },
      { name: "break_minutes", label: "Break (minutes)", type: "number", required: true, dp: 0, min: 0, max: 240 },
      { name: "grace_minutes", label: "Grace (minutes)", type: "number", required: true, dp: 0, min: 0, max: 120 },
      { name: "night", label: "Night shift", type: "bool" },
    ] },
  { key: "public-holidays", title: "Public holidays", group: "HR and payroll", module: "hr", table: "public_holiday", pk: ["holiday_date"], hasActive: true, order: "holiday_date",
    note: "Holidays are not counted as leave days, and work on them is holiday overtime.",
    fields: [{ name: "holiday_date", label: "Date", type: "date", required: true }, { name: "name", label: "Holiday", type: "text", required: true }] },
  { key: "leave-types", title: "Leave types", group: "HR and payroll", module: "hr", table: "leave_type", pk: ["code"], hasActive: true, order: "sort, name_en",
    note: "Annual leave under the labour law accrues 2 days a month in the first year after 6 months, then 30 days a year. Other types give a yearly entitlement.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[a-z_]{2,30}$", hint: "Small letters and _" },
      { name: "name_en", label: "Name", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "paid", label: "Paid", type: "bool" },
      { name: "accrual", label: "Entitlement", type: "select", required: true, values: [["labour_law_annual", "Labour law annual leave"], ["yearly", "Fixed days a year"], ["none", "No entitlement (taken as needed)"]] },
      { name: "entitlement_days", label: "Days a year", type: "number", required: true, dp: 2, min: 0, max: 365 },
      { name: "allow_negative", label: "Can go below zero", type: "bool" },
      { name: "sort", label: "Order", type: "number", dp: 0, min: 0, max: 999 },
    ] },
  { key: "salary-components", title: "Salary components", group: "HR and payroll", module: "hr", table: "salary_component", pk: ["code"], hasActive: true, order: "sort, name_en",
    note: "Earnings and deductions on the salary structure, which ones count for gratuity, leave salary and overtime, the WPS column, and the ledger account they post to.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[a-z_]{2,30}$", hint: "Small letters and _" },
      { name: "name_en", label: "Name", type: "text", required: true }, { name: "name_ar", label: "Name (Arabic)", type: "text" },
      { name: "kind", label: "Kind", type: "select", required: true, values: [["earning", "Earning"], ["deduction", "Deduction"]] },
      { name: "fixed", label: "Fixed every month", type: "bool" },
      { name: "counts_gratuity", label: "Counts for gratuity", type: "bool" }, { name: "counts_leave_salary", label: "Counts for leave salary", type: "bool" },
      { name: "counts_overtime", label: "Counts for overtime", type: "bool" },
      { name: "wps_column", label: "WPS column", type: "select", required: true, values: [["fixed", "Fixed"], ["variable", "Variable"]] },
      { name: "account_id", label: "Ledger account", type: "select", sql: "SELECT id::text, code || ' · ' || name FROM account WHERE active AND account_type IN ('expense','liability','asset') ORDER BY code", hint: "Blank posts to the salary expense rule" },
      { name: "sort", label: "Order", type: "number", dp: 0, min: 0, max: 999 },
    ] },
  { key: "employee-fields", title: "Extra employee fields", group: "HR and payroll", module: "hr", table: "custom_field", pk: ["id"], autoId: true, hasActive: true, order: "tab, sort, label",
    note: "Fields Superfix adds to the employee file without a code change. Hidden from the roles listed.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[a-z_]{2,30}$", hint: "Small letters and _" },
      { name: "label", label: "Label", type: "text", required: true },
      { name: "field_type", label: "Type", type: "select", required: true, values: [["text", "Text"], ["number", "Number"], ["date", "Date"], ["dropdown", "Dropdown"], ["yes_no", "Yes or no"], ["attachment", "Attachment"]] },
      { name: "options", label: "Dropdown choices", type: "text", hint: "Comma separated, for a dropdown" },
      { name: "required", label: "Required", type: "bool" },
      { name: "tab", label: "Tab", type: "select", required: true, values: [["personal", "Personal"], ["job", "Job"], ["documents", "Documents"], ["other", "Other"]] },
      { name: "hidden_roles", label: "Hidden from roles", type: "text", hint: "Role codes, comma separated, e.g. technician,advisor" },
      { name: "sort", label: "Order", type: "number", dp: 0, min: 0, max: 999 },
    ] },
  { key: "letter-templates", title: "HR letter templates", group: "HR and payroll", module: "hr", table: "letter_template", pk: ["code"], hasActive: true, order: "code",
    note: "Placeholders: {name} {name_ar} {emp_no} {designation} {branch} {nationality} {joining_date} {leaving_date} {passport_no} {basic} {salary_total} {bank} {iban} {addressed_to} {date}.",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, pattern: "^[a-z_]{2,30}$", hint: "Small letters and _" },
      { name: "name_en", label: "Name", type: "text", required: true },
      { name: "shows_salary", label: "Shows salary (needs approval)", type: "bool" },
      { name: "body_en", label: "Text (English)", type: "textarea", required: true }, { name: "body_ar", label: "Text (Arabic)", type: "textarea" },
    ] },
  { key: "hr-checklists", title: "Joining and leaving checklists", group: "HR and payroll", module: "hr", table: "checklist_template", pk: ["id"], autoId: true, hasActive: true, order: "kind, sort",
    note: "Items copied to each new joiner or leaver.",
    fields: [
      { name: "kind", label: "Checklist", type: "select", required: true, values: [["joining", "Joining"], ["leaving", "Leaving"]] },
      { name: "item", label: "Item", type: "text", required: true },
      { name: "sort", label: "Order", type: "number", dp: 0, min: 0, max: 999 },
    ] },
];

export const masterDef = (key: string) => {
  const d = MASTERS.find((m) => m.key === key);
  if (!d) throw notFound("Master");
  return d;
};

const q = (id: string) => `"${id.replace(/"/g, "")}"`;
const cols = (d: MDef) => [...new Set([...d.pk, ...d.fields.map((f) => f.name), ...(d.hasActive ? ["active"] : [])])];

export const masterModule = (d: MDef) => (d.module ?? "settings") as Screen;
export const mastersFor = (ctx: Ctx) => MASTERS.filter((m) => canAnywhere(ctx, masterModule(m), "view"));

export async function getMaster(ctx: Ctx, key: string) {
  const d = masterDef(key);
  assertCan(ctx, masterModule(d), "view");
  return withTx(ctx, async (c) => {
    const rows = (await c.query(`SELECT ${cols(d).map((x) => `${q(x)}${x === "id" || x.endsWith("_id") ? "::text" : ""}${["holiday_date"].includes(x) ? "::text" : ""} ${q(x)}`).join(", ")} FROM ${q(d.table)} ORDER BY ${d.order}`)).rows;
    const options: Record<string, [string, string][]> = {};
    for (const f of d.fields) {
      if (f.values) options[f.name] = f.values;
      else if (f.lookup) options[f.name] = (await c.query("SELECT code, name_en FROM lookup_value WHERE list = $1 AND active ORDER BY sort, name_en", [f.lookup])).rows.map((r) => [r.code, r.name_en]);
      else if (f.sql) options[f.name] = (await c.query({ text: f.sql, rowMode: "array" })).rows.map((r) => [String(r[0]), String(r[1])]);
    }
    return { def: d, rows, options };
  });
}

function parse(_d: MDef, f: MField, raw: unknown, stored?: unknown) {
  const s = raw === undefined || raw === null ? "" : String(raw).trim();
  const bad = (msg: string) => invalid(msg, { field: f.name });
  if (f.type === "bool") return s === "on" || s === "true";
  if (!s) {
    if (f.required) throw bad(`${f.label} is required.`);
    if (f.name === "hidden_roles") return "";
    return f.type === "number" ? (f.name === "sort" ? 0 : null) : null;
  }
  if (f.type === "number") {
    try { return parseDec(s, f.label, { min: f.min ?? undefined, max: f.max ?? undefined, dp: f.dp ?? 2 }).toString(); }
    catch (e) { throw bad(`${(e as Error).message}.`); }
  }
  if (f.type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)))) throw bad(`${f.label}: pick a date.`);
  if (f.type === "time" && !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(s)) throw bad(`${f.label}: give a time like 08:00.`);
  if (f.type === "list") return s.split(",").map((x) => x.trim()).filter(Boolean);
  if (f.rule) return keptRule(f.rule, s, stored, f.name, f.label);
  if (f.pattern && !new RegExp(f.pattern).test(s)) throw bad(`${f.label} is not in the right format.${f.hint ? ` ${f.hint}.` : ""}`);
  if (f.name.endsWith("_regex")) { try { new RegExp(s); } catch { throw bad(`${f.label} is not a valid pattern.`); } }
  return s;
}

/** Adds or edits a master record. `key` is the JSON of the primary key when editing. */
export async function saveMaster(ctx: Ctx, mkey: string, form: Record<string, unknown>, editKey?: string | null, opts: { addFrom?: Screen } = {}) {
  const d = masterDef(mkey);
  // "+ Add new" beside a dropdown: adding (never changing) is allowed to whoever may create the documents that use the list.
  if (opts.addFrom && !editKey) assertCan(ctx, opts.addFrom, "create");
  else assertCan(ctx, masterModule(d), editKey ? "edit" : "create");
  if (!editKey && d.noCreate) throw invalid(`New ${d.title.toLowerCase()} are added by the system, not here.`);
  return withTx(ctx, async (c) => {
    const values: Record<string, unknown> = {};
    const where0 = d.pk.map((k, i) => `${q(k)} = $${i + 1}`).join(" AND ");
    const stored = editKey ? (await c.query(`SELECT * FROM ${q(d.table)} WHERE ${where0}`, JSON.parse(editKey))).rows[0] ?? {} : {};
    for (const f of d.fields) {
      if (editKey && d.pk.includes(f.name)) continue; // keys are fixed once created
      const v = parse(d, f, form[f.name], stored[f.name]);
      if (f.addList && v !== null) await keepInList(c, f.addList, String(v));
      const opts = f.values ?? null;
      if (opts && v !== null && !opts.some(([o]) => o === v)) throw invalid(`Choose a valid ${f.label.toLowerCase()}.`, { field: f.name });
      if (f.lookup && v !== null && !(await c.query("SELECT 1 FROM lookup_value WHERE list = $1 AND code = $2 AND active", [f.lookup, v])).rowCount) throw invalid(`Choose a valid ${f.label.toLowerCase()}.`, { field: f.name });
      if (f.sql && v !== null && !(await c.query({ text: f.sql, rowMode: "array" })).rows.some((r) => String(r[0]) === v)) throw invalid(`Choose a valid ${f.label.toLowerCase()}.`, { field: f.name });
      values[f.name] = v;
    }
    // Client, 7 Dec: the Type and Sub-type follow the Group when they are left empty (Sub-type is no longer required).
    if (d.key === "accounts") {
      const g = String(values.account_group ?? "");
      const nat = await groupNature(c, g);
      if (!values.account_type) values.account_type = (editKey ? stored.account_type : null) ?? nat?.type ?? null;
      if (!values.account_type) throw invalid("Choose the type: this group has no accounts yet to take it from.", { field: "account_type" });
      if (!values.sub_type) values.sub_type = (editKey ? stored.sub_type : null) ?? nat?.sub ?? "normal";
    }
    // Client, 4 Dec: a new ledger account without a code gets the next free number of its type (1xxx assets and so on).
    if (d.key === "accounts" && !values.code) values.code = editKey ? stored.code : await nextAccountCode(c, String(values.account_type ?? ""));
    try {
      if (editKey) {
        const keyVals: unknown[] = JSON.parse(editKey);
        const where = d.pk.map((k, i) => `${q(k)} = $${i + 1}`).join(" AND ");
        const before = (await c.query(`SELECT * FROM ${q(d.table)} WHERE ${where} FOR UPDATE`, keyVals)).rows[0];
        if (!before) throw notFound(d.title);
        const names = Object.keys(values);
        await c.query(`UPDATE ${q(d.table)} SET ${names.map((n, i) => `${q(n)} = $${d.pk.length + i + 1}`).join(", ")} WHERE ${where}`, [...keyVals, ...names.map((n) => values[n])]);
        await audit(c, ctx, `master:${d.table}`, String(keyVals.join("/")), "update", diff(before, values), null);
        return { key: editKey };
      }
      const names = Object.keys(values);
      const r = await c.query(`INSERT INTO ${q(d.table)} (${names.map(q).join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING ${d.pk.map((k) => `${q(k)}::text`).join(", ")}`,
        names.map((n) => values[n]));
      const keyVals = d.pk.map((k) => r.rows[0][k]);
      await audit(c, ctx, `master:${d.table}`, String(keyVals.join("/")), "create", values, null);
      return { key: JSON.stringify(keyVals) };
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "23505" && (e as { constraint?: string }).constraint === "item_barcode_key") throw new AppError("conflict", "Another part already has this barcode.");
      if (code === "23505") throw new AppError("conflict", `A record with this ${d.fields.find((f) => d.pk.includes(f.name) || f.name === "code" || f.name === "part_no")?.label.toLowerCase() ?? "key"} already exists.`);
      if (code === "23503" || code === "23514") throw invalid("That value is not allowed here.");
      throw e;
    }
  });
}

/** Adds a name to a pick list when it is not there yet (see MField.addList). */
async function keepInList(c: import("pg").PoolClient, list: string, name: string) {
  if ((await c.query("SELECT 1 FROM lookup_value WHERE list = $1 AND lower(name_en) = lower($2)", [list, name])).rowCount) return;
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 34) || "item";
  const taken = new Set((await c.query("SELECT code FROM lookup_value WHERE list = $1", [list])).rows.map((r) => r.code as string));
  let code = base; for (let i = 2; taken.has(code); i++) code = `${base}_${i}`;
  await c.query("INSERT INTO lookup_value (list, code, name_en, sort) VALUES ($1,$2,$3,100)", [list, code, name]);
}

const TYPE_START: Record<string, number> = { asset: 1000, liability: 2000, equity: 3000, income: 4000, expense: 5000 };
/** The next free 4-digit code in the type's range (assets 1000-1999, liabilities 2000-2999, ...; expenses 5000-9999). */
export async function nextAccountCode(c: import("pg").PoolClient, type: string) {
  const start = TYPE_START[type];
  if (!start) throw invalid("Choose the type first.", { field: "account_type" });
  const end = type === "expense" ? 9999 : start + 999;
  const used = new Set((await c.query("SELECT code FROM account WHERE code ~ '^[0-9]{4}$'")).rows.map((r) => Number(r.code)));
  const top = Math.max(start - 10, ...[...used].filter((n) => n >= start && n <= end));
  for (let n = Math.ceil((top + 1) / 10) * 10; n <= end; n += 10) if (!used.has(n)) return String(n);
  for (let n = start; n <= end; n++) if (!used.has(n)) return String(n);
  throw invalid("No free code is left for this type. Type a code.", { field: "code" });
}

export async function setMasterActive(ctx: Ctx, mkey: string, editKey: string, active: boolean) {
  const d = masterDef(mkey);
  assertCan(ctx, masterModule(d), "edit");
  if (!d.hasActive) throw invalid("These records cannot be deactivated.");
  return withTx(ctx, async (c) => {
    const keyVals: unknown[] = JSON.parse(editKey);
    const where = d.pk.map((k, i) => `${q(k)} = $${i + 1}`).join(" AND ");
    const r = await c.query(`UPDATE ${q(d.table)} SET active = $${d.pk.length + 1} WHERE ${where}`, [...keyVals, active]);
    if (!r.rowCount) throw notFound(d.title);
    await audit(c, ctx, `master:${d.table}`, String(keyVals.join("/")), active ? "activate" : "deactivate", null, null);
  });
}
