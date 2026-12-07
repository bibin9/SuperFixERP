"use client";
import { useEffect } from "react";

/**
 * Client, 7 Dec: on the chart of accounts, picking a Group fills in the Type and Sub-type (both can still be changed).
 * Works on every account form on the page (new account and edit), as the selects are set as if picked by hand.
 */
export function AccountGroupAutofill({ natures }: { natures: Record<string, { type: string; sub: string }> }) {
  useEffect(() => {
    const on = (e: Event) => {
      const g = e.target as HTMLSelectElement;
      if (!(g instanceof HTMLSelectElement) || g.name !== "account_group" || !g.form) return;
      const n = natures[g.value];
      if (!n) return;
      for (const [name, v] of [["account_type", n.type], ["sub_type", n.sub]] as const) {
        const s = g.form.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
        if (s && s.value !== v && [...s.options].some((o) => o.value === v)) { s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }
      }
    };
    document.addEventListener("change", on);
    return () => document.removeEventListener("change", on);
  }, [natures]);
  return null;
}
