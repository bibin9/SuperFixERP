import { invalid } from "./errors";
import { checkRule, isIsoDate, type RuleName } from "./rules";

export const str = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
export const optStr = (v: unknown) => str(v) || null;

export function required(v: unknown, field: string) {
  const s = str(v);
  if (!s) throw invalid(`${field} is required.`);
  return s;
}

/** Normalises a mobile to international format using the Countries master (CV-02, FSD 3.8). */
export function normaliseMobile(input: unknown, country: { dial_code: string; mobile_regex: string; name: string }) {
  let s = str(input).replace(/[\s\-()]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  else if (s.startsWith("00")) s = s.slice(2);
  if (s.startsWith(country.dial_code)) s = s.slice(country.dial_code.length);
  if (s.startsWith("0")) s = s.slice(1);
  if (!new RegExp(country.mobile_regex).test(s)) throw invalid(`Mobile number is not valid for ${country.name}.${country.dial_code === "971" ? " Type it like 050 123 4567." : ""}`, { field: "mobile" });
  return `+${country.dial_code}${s}`;
}

/** VIN: 17 letters and digits, no I, O or Q (FSD 3.8). */
export function normaliseVin(input: unknown) {
  return optRule("vin", input, "vin");
}

/** TRN: 15 digits starting 100. */
export function normaliseTrn(input: unknown, field = "trn") {
  return optRule("trn", input, field, "TRN");
}

/** Emirates ID: 15 digits starting 784, stored 784-YYYY-NNNNNNN-C. */
export function normaliseEmiratesId(input: unknown, field = "id_number") {
  return rule("emirates_id", input, field);
}

/** Checks a value against a shared field rule (lib/rules.ts) and returns it cleaned up; the message names the field. */
export function rule(name: RuleName, input: unknown, field?: string, label?: string): string {
  const r = checkRule(name, input, label);
  if (!r.ok) throw invalid(r.error, field ? { field } : undefined);
  return r.value;
}

/** As rule(), but an empty value is allowed (null). */
export function optRule(name: RuleName, input: unknown, field?: string, label?: string): string | null {
  return str(input) ? rule(name, input, field, label) : null;
}

/**
 * As optRule(), but a value that is the same as the one already stored is kept as it is. Records saved
 * before a rule was added (UAT and migrated data) can still be edited for other reasons; the value is
 * checked as soon as someone changes it. scripts/check-data.ts lists the stored values that fail.
 */
export function keptRule(name: RuleName, input: unknown, stored: unknown, field?: string, label?: string): string | null {
  const s = str(input);
  if (stored !== undefined && stored !== null && s !== "" && s === String(stored).trim()) return String(stored);
  return optRule(name, input, field, label);
}

/** A calendar date YYYY-MM-DD, or null when empty. */
export function optIsoDate(input: unknown, field: string, label: string) {
  const s = str(input);
  if (!s) return null;
  if (!isIsoDate(s)) throw invalid(`${label} is not a valid date.`, { field });
  return s;
}

export function int(v: unknown, field: string, min?: number, max?: number) {
  const s = str(v);
  if (!/^-?\d+$/.test(s)) throw invalid(`${field} must be a whole number.`);
  const n = Number(s);
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) throw invalid(`${field} must be between ${min} and ${max}.`);
  return n;
}

export const optInt = (v: unknown, field: string, min?: number, max?: number) => (str(v) ? int(v, field, min, max) : null);

export function checkVersion(row: { version: number }, submitted: unknown) {
  if (submitted !== undefined && submitted !== null && str(submitted) !== "" && Number(submitted) !== row.version) {
    throw invalid("Someone else changed this record. Reload to see their change.");
  }
}

/**
 * UAT, 7 Dec: the highest odometer reading accepted anywhere (check-in, enquiry, job card, quick job, new car, key
 * drop, delivery). HQ-0013 was saved at 5,000,000 km; no car or truck the workshop sees gets near 2,000,000 km.
 */
export const MAX_ODOMETER_KM = 2_000_000;
/** A reading saved before the limit that is above it (HQ-0013) is a typing mistake: it is not used as the "last reading". */
export const realOdometer = (n: unknown) => (n != null && Number(n) > 0 && Number(n) <= MAX_ODOMETER_KM ? Number(n) : null);
/** An odometer reading in km, or null when empty: a whole number from 0 to MAX_ODOMETER_KM. */
export function optOdometer(v: unknown, field = "Odometer", key = "odometer_in") {
  const s = str(v).replace(/[,\s]/g, "");
  if (!s) return null;
  if (!/^\d+$/.test(s)) throw invalid(`${field} must be a whole number of km.`, { field: key });
  const n = Number(s);
  if (n > MAX_ODOMETER_KM) throw invalid(`${field} of ${n.toLocaleString("en-US")} km is too high. The most accepted is ${MAX_ODOMETER_KM.toLocaleString("en-US")} km: check the reading.`, { field: key });
  return n;
}
