/**
 * Lists stored values that do not pass the field rules (lib/rules.ts). Read-only: nothing is changed.
 *
 * Records saved before the rules existed (UAT loads, migrated data) stay as they are and can still be
 * edited for other reasons; a value is checked as soon as someone changes it. Run this to get the list
 * of values to correct:
 *
 *   npm run data:check                 table on screen
 *   npm run data:check -- --csv out.csv   also writes a CSV (record, field, value, problem)
 *
 * It reads the database named in .env (DB_NAME on PG_ADMIN_URL), or CHECK_DATABASE_URL when set. Use the database
 * owner's connection, never the app role (superfix_app): row-level security hides every branch's rows from
 * the app role outside a signed-in request, so the check would find nothing.
 */
import fs from "node:fs";
import { Client } from "pg";
import { dbConfig } from "../lib/env";
import { checkRule, ruleForIdType, defaultLabel, type RuleName } from "../lib/rules";

export type Finding = { area: string; record: string; field: string; value: string; problem: string; severity: "error" | "warning" };

type Check = { area: string; sql: string; fields: { col: string; label?: string; rule: RuleName | ((row: Record<string, string>) => RuleName | null) }[]; record: (r: Record<string, string>) => string };

const CHECKS: Check[] = [
  { area: "Customers", record: (r) => `${r.customer_no} ${r.name}`,
    sql: `SELECT customer_no, coalesce(company_name, concat_ws(' ', first_name, last_name)) name, country_code, mobile, email, trn, id_type, id_number, contact_phone FROM customer WHERE active AND NOT is_walk_in`,
    fields: [
      { col: "mobile", label: "Mobile", rule: (r) => (r.country_code === "AE" ? "phone" : null) },
      { col: "email", rule: "email" }, { col: "trn", rule: "trn" }, { col: "contact_phone", label: "Contact phone", rule: "phone" },
      { col: "id_number", rule: (r) => (r.id_type ? ruleForIdType(r.id_type) : null) },
    ] },
  { area: "Vehicles", record: (r) => `${r.registered_in} ${r.plate_code ?? ""} ${r.plate_number}`,
    sql: "SELECT registered_in, plate_code, plate_number, vin FROM vehicle WHERE active", fields: [{ col: "vin", rule: "vin" }] },
  { area: "Employees", record: (r) => `${r.emp_no} ${r.name}`,
    sql: "SELECT emp_no, first_name || ' ' || last_name name, mobile, email, mohre_person_code, labour_card_no, iban, wps_card_no FROM employee WHERE status <> 'left'",
    fields: [
      { col: "mobile", rule: "mobile" }, { col: "email", rule: "email" }, { col: "mohre_person_code", rule: "mohre_person_code" },
      { col: "labour_card_no", rule: "labour_card" }, { col: "iban", rule: "iban" }, { col: "wps_card_no", rule: "wps_card" },
    ] },
  { area: "Employee documents", record: (r) => `${r.emp_no} ${r.name} (${r.doc_type})`,
    sql: `SELECT e.emp_no, e.first_name || ' ' || e.last_name name, r.data->>'doc_type' doc_type, r.data->>'number' number
            FROM employee_record r JOIN employee e ON e.id = r.employee_id WHERE r.kind = 'document' AND r.status = 'active'`,
    fields: [{ col: "number", label: "Number", rule: (r) => ruleForIdType(r.doc_type ?? "") }] },
  { area: "Suppliers", record: (r) => `${r.code} ${r.name_en}`,
    sql: "SELECT code, name_en, trn, phone, email, iban FROM supplier WHERE active",
    fields: [{ col: "trn", rule: "trn" }, { col: "phone", rule: "phone" }, { col: "email", rule: "email" }, { col: "iban", rule: "iban" }] },
  { area: "Bank accounts", record: (r) => r.name, sql: "SELECT name, iban FROM bank_account WHERE active", fields: [{ col: "iban", rule: "iban" }] },
  { area: "Branches", record: (r) => `${r.code} ${r.name_en}`, sql: "SELECT code, name_en, phone, whatsapp_number FROM branch WHERE active",
    fields: [{ col: "phone", rule: "phone" }, { col: "whatsapp_number", label: "WhatsApp number", rule: "phone" }] },
  { area: "Users", record: (r) => r.username, sql: "SELECT username, mobile, email FROM app_user WHERE status = 'active'",
    fields: [{ col: "mobile", rule: "mobile" }, { col: "email", rule: "email" }] },
];

/** Dates that are out of order on employee records and files. */
const DATE_CHECKS: { area: string; sql: string; problem: string; field: string }[] = [
  { area: "Employee documents", field: "expiry_date", problem: "The expiry date is not after the issue date.",
    sql: `SELECT e.emp_no || ' ' || e.first_name || ' ' || e.last_name || ' (' || coalesce(r.data->>'doc_type', r.kind) || ')' record, (r.data->>'issue_date') || ' → ' || (r.data->>'expiry_date') value
            FROM employee_record r JOIN employee e ON e.id = r.employee_id
           WHERE r.status = 'active' AND r.data->>'issue_date' ~ '^\\d{4}-\\d{2}-\\d{2}$' AND r.data->>'expiry_date' ~ '^\\d{4}-\\d{2}-\\d{2}$' AND r.data->>'expiry_date' <= r.data->>'issue_date'` },
  { area: "Employees", field: "date_of_birth", problem: "The employee is under 15 on the joining date, or the date of birth is in the future.",
    sql: `SELECT emp_no || ' ' || first_name || ' ' || last_name record, to_char(date_of_birth, 'YYYY-MM-DD') value FROM employee
           WHERE status <> 'left' AND date_of_birth IS NOT NULL AND (date_of_birth > current_date OR date_of_birth + interval '15 years' > joining_date)` },
];

export async function checkData(url: string): Promise<Finding[]> {
  const c = new Client({ connectionString: url });
  await c.connect();
  const out: Finding[] = [];
  try {
    for (const ch of CHECKS) {
      for (const r of (await c.query(ch.sql)).rows as Record<string, string>[]) {
        for (const f of ch.fields) {
          const v = r[f.col];
          if (v === null || v === undefined || String(v).trim() === "") continue;
          const rule = typeof f.rule === "function" ? f.rule(r) : f.rule;
          if (!rule) continue;
          const label = f.label ?? defaultLabel(rule);
          const res = checkRule(rule, v, label);
          if (!res.ok) out.push({ area: ch.area, record: ch.record(r).trim(), field: f.col, value: String(v), problem: res.error, severity: "error" });
          else if (res.warning) out.push({ area: ch.area, record: ch.record(r).trim(), field: f.col, value: String(v), problem: res.warning, severity: "warning" });
        }
      }
    }
    for (const d of DATE_CHECKS)
      for (const r of (await c.query(d.sql)).rows) out.push({ area: d.area, record: r.record, field: d.field, value: r.value, problem: d.problem, severity: "error" });
  } finally { await c.end(); }
  return out;
}

const csvCell = (s: string) => {
  const v = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;   // never a formula when opened in Excel
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

async function main() {
  const url = process.env.CHECK_DATABASE_URL || dbConfig().adminUrl;
  const rows = await checkData(url);
  const errors = rows.filter((r) => r.severity === "error").length;
  if (!rows.length) { console.log("All stored values pass the field rules."); return; }
  console.table(rows.map((r) => ({ Area: r.area, Record: r.record, Field: r.field, Value: r.value, Problem: r.problem, Level: r.severity })));
  console.log(`${errors} value(s) to correct, ${rows.length - errors} to double-check.`);
  const i = process.argv.indexOf("--csv");
  if (i > 0 && process.argv[i + 1]) {
    const lines = ["Area,Record,Field,Value,Problem,Level", ...rows.map((r) => [r.area, r.record, r.field, r.value, r.problem, r.severity].map(csvCell).join(","))];
    fs.writeFileSync(process.argv[i + 1], lines.join("\n") + "\n");
    console.log(`Written to ${process.argv[i + 1]}`);
  }
}

if (process.argv[1] && /check-data\.ts$/.test(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
