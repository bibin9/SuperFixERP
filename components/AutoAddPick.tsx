"use client";
import { useEffect, useState } from "react";

/**
 * In-table entry for a new line. UAT, 3 Dec ("if we put quantity, take that same quantity"): picking the work or
 * part no longer adds the line at once with its standard quantity. The cursor goes to Qty; the line is added with
 * exactly what was typed when Add (or Enter) is pressed. An empty Qty or Price takes the standard hours or 1, and
 * the list price; the row's total shows as it is typed.
 *
 * A form marked data-carry="save-quote" (this new-line form, and the ✕ on each line) also sends the changes typed in
 * the other lines, so adding or removing a line does not lose them.
 */
export function AutoAddPick({ form, select = "pick" }: { form: string; select?: string }) {
  const [picked, setPicked] = useState<string>("");
  useEffect(() => {
    const sel = document.querySelector<HTMLSelectElement>(`select[name="${select}"][form="${form}"]`);
    if (!sel) return;
    const on = () => {
      const v = sel.value;
      setPicked(v);
      const desc = document.querySelector<HTMLInputElement>(`input[name="description"][form="${form}"]`);
      if (desc) { desc.hidden = v !== "outside"; desc.required = v === "outside"; }
      if (v === "outside") desc?.focus();
      else if (v) document.querySelector<HTMLInputElement>(`input[name="qty"][form="${form}"]`)?.focus();
    };
    sel.addEventListener("change", on);
    return () => sel.removeEventListener("change", on);
  }, [form, select]);
  useEffect(() => {
    const carry = (e: Event) => {
      const f = e.target as HTMLFormElement | null;
      const from = f?.dataset?.carry;
      if (!f || f.tagName !== "FORM" || !from) return;
      f.querySelectorAll("input[data-carried]").forEach((i) => i.remove());
      document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[form="${from}"][name^="ln."]`).forEach((el) => {
        const h = document.createElement("input");
        h.type = "hidden"; h.name = el.name; h.value = el.value; h.dataset.carried = "";
        f.appendChild(h);
      });
    };
    document.addEventListener("submit", carry, true);
    return () => document.removeEventListener("submit", carry, true);
  }, []);
  return picked ? <button form={form} className="btn green sm shrink" style={{ marginTop: 4 }}>Add line</button> : null;
}
