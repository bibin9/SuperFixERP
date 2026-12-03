"use client";
import { useEffect, useState } from "react";

/**
 * In-table entry for a new line (UAT, 2 Dec): picking a service or a part from the search adds the line at once,
 * with whatever qty, price and request are typed beside it; change them afterwards in the line itself.
 * Outside work needs its description and price first, so only then an Add button shows.
 */
export function AutoAddPick({ form, select = "pick" }: { form: string; select?: string }) {
  const [outside, setOutside] = useState(false);
  useEffect(() => {
    const sel = document.querySelector<HTMLSelectElement>(`select[name="${select}"][form="${form}"]`);
    const f = document.getElementById(form) as HTMLFormElement | null;
    if (!sel || !f) return;
    const on = () => {
      const v = sel.value;
      setOutside(v === "outside");
      const desc = document.querySelector<HTMLInputElement>(`input[name="description"][form="${form}"]`);
      if (desc) { desc.hidden = v !== "outside"; desc.required = v === "outside"; }
      if (v.startsWith("svc:") || v.startsWith("item:")) f.requestSubmit();
      if (v === "outside") document.querySelector<HTMLInputElement>(`input[name="description"][form="${form}"]`)?.focus();
    };
    sel.addEventListener("change", on);
    return () => sel.removeEventListener("change", on);
  }, [form, select]);
  return outside ? <button form={form} className="btn green sm shrink">Add</button> : null;
}
