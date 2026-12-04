/**
 * Field rules shared by the server (lib/validate.ts throws on them) and the browser
 * (components/FieldRules.tsx checks the same rules while the user types), so a value the screen
 * accepts is a value the server accepts, with the same message.
 *
 * No imports: this file is bundled into the browser.
 *
 * Each rule takes what was typed and returns the value to store (cleaned up, for example spaces
 * removed and capitals) or the message to show. A rule may also return a warning: the value is
 * saved, but the screen asks the user to double-check it (for example an Emirates ID whose check
 * digit does not match, which old cards and test data sometimes have).
 */

export type RuleName =
  | "emirates_id" | "mobile" | "phone" | "email" | "trn" | "iban" | "vin" | "passport"
  | "labour_card" | "mohre_person_code" | "wps_card" | "visa_file" | "driving_licence" | "national_id";

export type Checked = { ok: true; value: string; warning?: string } | { ok: false; error: string };

const ok = (value: string, warning?: string): Checked => (warning ? { ok: true, value, warning } : { ok: true, value });
const no = (error: string): Checked => ({ ok: false, error });
const squash = (s: string) => s.replace(/[\s\-–.()]/g, "");

/** Luhn (mod 10) check over a string of digits. The last digit of an Emirates ID is a Luhn check digit. */
export function luhnOk(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** ISO 13616 IBAN check: move the first four characters to the end, letters to numbers, mod 97 must be 1. */
export function ibanOk(iban: string) {
  const r = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of r) {
    const n = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

/** Puts the two check digits into an IBAN body (used to make valid demo IBANs). */
export function ibanWithCheck(country: string, bban: string) {
  for (let k = 2; k <= 98; k++) {
    const cand = `${country}${String(k).padStart(2, "0")}${bban}`;
    if (ibanOk(cand)) return cand;
  }
  throw new Error("no IBAN check digits");
}

/**
 * A phone number in international form (+<country><number>). UAE numbers may be typed the local way:
 * 050 123 4567, 50 123 4567, 04 123 4567, 00971 50 ..., 971 50 ... .
 */
function intlPhone(raw: string): string | null {
  let s = squash(raw);
  if (!s) return null;
  if (s.startsWith("+")) s = s.slice(1);
  else if (s.startsWith("00")) s = s.slice(2);
  else if (s.startsWith("0")) s = "971" + s.slice(1);              // UAE local: 05x xxx xxxx or 0x xxx xxxx
  else if (/^5\d{8}$/.test(s)) s = "971" + s;                      // UAE mobile without the 0
  if (!/^\d+$/.test(s)) return null;
  return s;
}

function mobile(raw: string, landlineOk: boolean, label: string): Checked {
  const s = intlPhone(raw);
  if (!s) return no(`${label} must be digits only, like 050 123 4567 or +971 50 123 4567.`);
  if (s.startsWith("971")) {
    const n = s.slice(3).replace(/^0/, "");
    if (/^5\d{8}$/.test(n)) return ok(`+971${n}`);
    if (landlineOk && /^[2-9]\d{7}$/.test(n)) return ok(`+971${n}`);
    if (/^800\d{2,9}$|^600\d{6}$/.test(n) && landlineOk) return ok(`+971${n}`);
    return no(landlineOk
      ? `${label} is not a valid UAE number. A mobile is 05x xxx xxxx (10 digits) and a landline 0x xxx xxxx (9 digits).`
      : `${label} is not a valid UAE mobile. It is 05x xxx xxxx: 10 digits starting 05.`);
  }
  if (s.length < 8 || s.length > 15) return no(`${label} is not a valid number. Type a UAE number like 050 123 4567, or a number from abroad with its country code, like +91 98765 43210.`);
  return ok(`+${s}`);
}

export function checkRule(rule: RuleName, input: unknown, label = defaultLabel(rule)): Checked {
  const raw = input === undefined || input === null ? "" : String(input).trim();
  switch (rule) {
    case "emirates_id": {
      const v = squash(raw);
      if (!/^\d+$/.test(v)) return no(`${label} must be digits only, like 784-1990-1234567-1.`);
      if (v.length !== 15) return no(`${label} must be 15 digits (you typed ${v.length}), like 784-1990-1234567-1.`);
      if (!v.startsWith("784")) return no(`${label} must start with 784.`);
      const year = Number(v.slice(3, 7));
      if (year < 1900 || year > new Date().getFullYear()) return no(`${label}: digits 4 to 7 are the year of birth (${v.slice(3, 7)} is not a valid year).`);
      const shown = `${v.slice(0, 3)}-${v.slice(3, 7)}-${v.slice(7, 14)}-${v.slice(14)}`;
      return ok(shown, luhnOk(v) ? undefined : `The last digit of this ${label} does not match the check digit. Please compare it with the card.`);
    }
    case "mobile": return mobile(raw, false, label);
    case "phone": return mobile(raw, true, label);
    case "email": {
      const v = raw.toLowerCase();
      if (v.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/.test(v) || v.includes(".."))
        return no(`${label} is not valid. Type it like name@example.com.`);
      return ok(v);
    }
    case "trn": {
      const v = squash(raw);
      if (!/^\d{15}$/.test(v)) return no(`${label} must be 15 digits (you typed ${v.replace(/\D/g, "").length}).`);
      if (!v.startsWith("100")) return no(`${label} must start with 100 (UAE tax registration numbers do).`);
      return ok(v);
    }
    case "iban": {
      const v = squash(raw).toUpperCase();
      if (!v.startsWith("AE")) return no(`${label} must be a UAE IBAN starting with AE.`);
      if (!/^AE\d{21}$/.test(v)) return no(`${label} must be AE followed by 21 digits (23 characters; you typed ${v.length}).`);
      if (!ibanOk(v)) return no(`${label} is not valid: the check digits do not match. Please copy it again from the bank letter.`);
      return ok(v);
    }
    case "vin": {
      const v = squash(raw).toUpperCase();
      if (v.length !== 17) return no(`${label} must be 17 characters (you typed ${v.length}).`);
      if (/[IOQ]/.test(v)) return no(`${label} never has the letters I, O or Q (they are 1 and 0).`);
      if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return no(`${label} must be 17 letters and digits, without I, O or Q.`);
      return ok(v);
    }
    case "passport": {
      const v = squash(raw).toUpperCase();
      if (!/^[A-Z0-9]{6,12}$/.test(v) || !/\d/.test(v)) return no(`${label} must be 6 to 12 letters and digits, like N1234567.`);
      return ok(v);
    }
    case "national_id": {
      const v = squash(raw).toUpperCase();
      if (!/^[A-Z0-9]{5,20}$/.test(v)) return no(`${label} must be 5 to 20 letters and digits.`);
      return ok(v);
    }
    case "labour_card": {
      const v = raw.replace(/\s/g, "").toUpperCase();
      if (!/^[A-Z0-9/-]{5,20}$/.test(v)) return no(`${label} must be 5 to 20 letters and digits.`);
      return ok(v);
    }
    case "mohre_person_code": {
      const v = squash(raw);
      if (!/^\d{14}$/.test(v)) return no(`${label} must be 14 digits (you typed ${v.replace(/\D/g, "").length}).`);
      return ok(v);
    }
    case "wps_card": {
      const v = squash(raw);
      if (!/^\d{8,19}$/.test(v)) return no(`${label} must be 8 to 19 digits, as printed on the salary card.`);
      return ok(v);
    }
    case "visa_file": {
      const v = raw.replace(/\s/g, "");
      if (!/^\d[\d/]{5,24}$/.test(v) || !/\d$/.test(v)) return no(`${label} is digits and slashes, like 201/2024/1234567.`);
      return ok(v);
    }
    case "driving_licence": {
      const v = squash(raw).toUpperCase();
      if (!/^[A-Z0-9]{4,20}$/.test(v)) return no(`${label} must be 4 to 20 letters and digits.`);
      return ok(v);
    }
  }
}

export function defaultLabel(rule: RuleName) {
  return ({
    emirates_id: "Emirates ID", mobile: "Mobile", phone: "Phone", email: "Email", trn: "TRN", iban: "IBAN", vin: "VIN",
    passport: "Passport number", national_id: "ID number", labour_card: "Labour card no.", mohre_person_code: "MOHRE person code",
    wps_card: "WPS card no.", visa_file: "Visa file number", driving_licence: "Driving licence number",
  } as Record<RuleName, string>)[rule];
}

/** The rule for an ID number, chosen by the ID type picked next to it (customer ID types, HR document types). */
export function ruleForIdType(idType: string): RuleName | null {
  const t = idType.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (t === "emirates_id") return "emirates_id";
  if (t === "passport") return "passport";
  if (t === "labour_card") return "labour_card";
  if (t === "visa") return "visa_file";
  if (t === "driving_licence") return "driving_licence";
  if (["national_id", "iqama"].includes(t)) return "national_id";
  return null;
}

/** Rules applied by input name on any form (the browser side). Server code calls the rule it needs directly. */
export const RULE_BY_FIELD: Record<string, RuleName> = {
  email: "email", trn: "trn", supplier_trn: "trn", iban: "iban", vin: "vin", emirates_id: "emirates_id",
  mohre_person_code: "mohre_person_code", labour_card_no: "labour_card", wps_card_no: "wps_card",
  contact_mobile: "phone", contact_phone: "phone", passport_no: "passport", phone: "phone", whatsapp_number: "phone",
};

/** Calendar date YYYY-MM-DD that exists. */
export const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Whole years between two ISO dates. */
export function yearsBetween(from: string, to: string) {
  const [y1, m1, d1] = from.split("-").map(Number), [y2, m2, d2] = to.split("-").map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}
