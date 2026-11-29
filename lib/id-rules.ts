/**
 * Length and character rules for customer ID numbers and the VIN, shared by the forms (to stop typing past
 * the limit) and the services (to refuse anything that gets past the form). No server-only imports.
 */
export type IdRule = { max: number; digits: boolean; hint: string };

const RULES: Record<string, IdRule> = {
  "Emirates ID": { max: 15, digits: true, hint: "15 digits, starting 784" },
  "National ID": { max: 12, digits: true, hint: "Up to 12 digits" },
  Iqama: { max: 10, digits: true, hint: "10 digits" },
  Passport: { max: 12, digits: false, hint: "Up to 12 letters and digits" },
};
const OTHER: IdRule = { max: 20, digits: false, hint: "Up to 20 letters and digits" };

export const idRule = (type: string | null | undefined): IdRule => (type && RULES[type]) || OTHER;

/** What the user may type for this ID type: digits only for numeric IDs, letters and digits otherwise, cut at the limit. */
export function cleanIdNumber(type: string | null | undefined, v: string) {
  const r = idRule(type);
  const s = r.digits ? v.replace(/\D/g, "") : v.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.slice(0, r.max);
}

export const VIN_LENGTH = 17;
/** Letters and digits of a VIN as typed: upper case, no I, O or Q, at most 17. */
export const cleanVin = (v: string) => v.toUpperCase().replace(/[^A-HJ-NPR-Z0-9]/g, "").slice(0, VIN_LENGTH);
/** The VIN inside a scanned code (a VIN barcode, or a registration card code that carries more than the VIN). */
export function vinFromScan(raw: string) {
  const s = raw.toUpperCase().replace(/[\s-]/g, "");
  const m = s.match(/[A-HJ-NPR-Z0-9]{17}/);
  return m ? m[0] : null;
}
