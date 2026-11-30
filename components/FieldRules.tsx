"use client";
import { useEffect } from "react";
import { checkRule, ruleForIdType, RULE_BY_FIELD, type RuleName } from "@/lib/rules";

/**
 * Checks fields while the user types, with the same rules and messages the server uses (lib/rules.ts):
 * Emirates ID, mobile, email, TRN, IBAN, VIN, passport, labour card, MOHRE code, WPS card and so on.
 *
 * A field gets a rule from data-rule="<rule>" (data-rule="off" turns it off), from its name (email, iban, trn,
 * vin, ...), or, for an ID number, from the ID type chosen next to it (id_type on customers, doc_type on HR
 * documents). A wrong value shows its message in red under the field when the user leaves it, and the form
 * is not sent until it is fixed (the browser's own check is used, so every submit button respects it).
 * A warning (for example an Emirates ID check digit that does not match) is shown in amber and does not stop
 * the form. The server checks everything again, so this is a convenience, never the only check.
 */

type El = HTMLInputElement | HTMLTextAreaElement;

const sibling = (el: El, name: string) => el.form?.querySelector<HTMLSelectElement | HTMLInputElement>(`[name="${name}"]`) ?? null;

export function ruleFor(el: El): RuleName | null {
  const set = el.dataset.rule;
  if (set === "off") return null;
  if (set) return set as RuleName;
  const name = el.name;
  if (name === "id_number") { const t = sibling(el, "id_type"); return t?.value ? ruleForIdType(t.value) : null; }
  if (name === "number") { const t = sibling(el, "doc_type"); return t?.value ? ruleForIdType(t.value) : null; }
  if (name === "mobile") {
    const ctry = sibling(el, "country_code");
    if (ctry) return ctry.value === "AE" ? "phone" : null;   // other countries: the server checks the country's own pattern
    return "mobile";
  }
  return RULE_BY_FIELD[name] ?? null;
}

/** Message labels where the rule's own name would read wrong (a customer's mobile may be a landline, so it uses the phone rule). */
const LABEL_BY_NAME: Record<string, string> = { mobile: "Mobile", contact_mobile: "Contact mobile", contact_phone: "Contact phone", whatsapp_number: "WhatsApp number" };

/**
 * Values cleaned up on the screen when the user leaves the field (the server stores the same form). Only plain
 * fields: the customer ID number and the VIN have their own typing filters (lib/id-rules.ts) and are left alone.
 */
const TIDY: RuleName[] = ["iban", "trn"];
const tidyOk = (el: El, r: RuleName) => TIDY.includes(r) || (el.name === "number" && r === "emirates_id");

/** The value the field had when the page showed it (a value saved before the rules may stay while it is not changed). */
const startOf = (el: El) => el.dataset.ruleStart ?? el.defaultValue;

function note(el: El, cls: "field-err" | "field-warn", msg: string | null) {
  const holder = el.closest(".field") ?? el.parentElement;
  const old = holder?.querySelector<HTMLElement>(`[data-rule-note="${CSS.escape(el.name)}"]`);
  if (!msg) {
    old?.remove();
    if (el.dataset.ruleInvalid) { el.removeAttribute("aria-invalid"); delete el.dataset.ruleInvalid; }
    return;
  }
  const box = old ?? document.createElement("div");
  box.className = cls; box.dataset.ruleNote = el.name; box.textContent = msg;
  box.setAttribute("role", cls === "field-err" ? "alert" : "status");
  if (!old) holder?.appendChild(box);
  if (cls === "field-err") { el.setAttribute("aria-invalid", "true"); el.dataset.ruleInvalid = "1"; }
  else if (el.dataset.ruleInvalid) { el.removeAttribute("aria-invalid"); delete el.dataset.ruleInvalid; }
}

/** Date pairs that must be in order on one form (same messages as the server). */
const DATE_AFTER: [string, string, string][] = [
  ["issue_date", "expiry_date", "The expiry date must be after the issue date."],
  ["start_date", "expiry_date", "The expiry date must be after the issue date."],
  ["completed_on", "expiry_date", "The expiry date must be after the issue date."],
  ["joining_date", "contract_end", "Contract end cannot be before the joining date."],
  ["joining_date", "probation_end", "Probation end cannot be before the joining date."],
];
/** Dates that cannot be in the future. */
const NOT_FUTURE: Record<string, string> = { issue_date: "Issued on", completed_on: "Completed on", date_of_birth: "Date of birth" };
const todayDubai = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });

function dateProblem(el: HTMLInputElement): string | null {
  if (!el.value) return null;
  if (NOT_FUTURE[el.name] && el.value > todayDubai()) return `${NOT_FUTURE[el.name]} cannot be in the future.`;
  for (const [a, b, msg] of DATE_AFTER) {
    if (el.name !== b) continue;
    const first = sibling(el, a);
    if (first?.value && (a === "joining_date" ? el.value < first.value : el.value <= first.value)) return msg;
  }
  return null;
}

/** quiet: while typing, only clear a message (never show a new one until the user leaves the field). */
function check(el: El, quiet: boolean, tidy = false) {
  if (el instanceof HTMLInputElement && el.type === "date") {
    const msg = dateProblem(el);
    el.setCustomValidity(msg ?? "");
    if (!quiet || !msg) note(el, "field-err", msg);
    return !msg;
  }
  const r = ruleFor(el);
  if (!r || el.disabled || !el.value.trim()) { el.setCustomValidity(""); note(el, "field-err", null); return true; }
  const res = checkRule(r, el.value, el.dataset.ruleLabel ?? LABEL_BY_NAME[el.name]);
  if (!res.ok && startOf(el) && el.value === startOf(el)) {
    // Saved before this check existed: the server keeps it while it is not changed, so only point it out.
    el.setCustomValidity("");
    if (!quiet) note(el, "field-warn", `${res.error} (Saved earlier: it can stay for now, but please correct it.)`);
    return true;
  }
  if (!res.ok) {
    el.setCustomValidity(res.error);
    if (!quiet) note(el, "field-err", res.error);
    return false;
  }
  el.setCustomValidity("");
  if (tidy && tidyOk(el, r) && el.value !== res.value) el.value = res.value;
  if (res.warning && !quiet) note(el, "field-warn", res.warning);
  else if (!res.warning) note(el, "field-err", null);
  return true;
}

const isField = (t: EventTarget | null): t is El => (t instanceof HTMLInputElement && !["hidden", "checkbox", "radio", "file", "submit", "button"].includes(t.type)) || t instanceof HTMLTextAreaElement;

export function FieldRules() {
  useEffect(() => {
    // Remember the value shown when the user first comes to a field (React keeps defaultValue in step with typing
    // on some fields). A field the server sent back with an error is never treated as unchanged.
    const onEnter = (e: Event) => { const t = e.target; if (isField(t) && t.dataset.ruleStart === undefined && !t.dataset.autoInvalid) t.dataset.ruleStart = t.value; };
    const onInput = (e: Event) => { if (isField(e.target)) check(e.target, true); };
    const onLeave = (e: Event) => { if (isField(e.target) && e.target.value) check(e.target, false, true); };
    // Changing the ID type re-checks the number next to it.
    const onChange = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type === "date" && t.form) {
        check(t, false);
        for (const [a, b] of DATE_AFTER) if (t.name === a) { const other = t.form.querySelector<HTMLInputElement>(`[name="${b}"]`); if (other?.value) check(other, false); }
        return;
      }
      if (t instanceof HTMLSelectElement && ["id_type", "doc_type", "country_code"].includes(t.name) && t.form) {
        for (const n of ["id_number", "number", "mobile"]) {
          const el = t.form.querySelector<El>(`[name="${n}"]`);
          if (el && el.value) check(el, false);
        }
      }
    };
    // The browser fires "invalid" on each wrong field when a submit is tried: show our message there too.
    const onInvalid = (e: Event) => { if (isField(e.target) && ruleFor(e.target)) check(e.target, false); };
    document.addEventListener("focusin", onEnter, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("focusout", onLeave, true);
    document.addEventListener("change", onChange, true);
    document.addEventListener("invalid", onInvalid, true);
    return () => {
      document.removeEventListener("focusin", onEnter, true);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("focusout", onLeave, true);
      document.removeEventListener("change", onChange, true);
      document.removeEventListener("invalid", onInvalid, true);
    };
  }, []);
  return null;
}
