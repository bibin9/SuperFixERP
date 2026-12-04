"use client";
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const KEY = "keep-place";
/** Forms that add or remove a line: the page comes back at the same place (UAT, 3 Dec). */
const FORMS = ["new-line-form", "po-new-line"];

/**
 * UAT, 3 Dec ("when adding line items the cursor goes up and the page refreshes"): after adding or removing a line,
 * the page stays where it was and the cursor goes back to the new-line row, ready for the next line. If the action
 * failed, the page opens at the top as before, so the message is seen.
 */
export function KeepPlace() {
  const path = usePathname();
  const sp = useSearchParams();
  useEffect(() => {
    const on = (e: Event) => {
      const f = e.target as HTMLFormElement | null;
      if (!f || f.tagName !== "FORM" || !(FORMS.includes(f.id) || f.dataset.keepPlace !== undefined)) return;
      sessionStorage.setItem(KEY, JSON.stringify({ path: location.pathname, y: window.scrollY, form: FORMS.includes(f.id) ? f.id : FORMS.find((id) => document.getElementById(id)) ?? null, at: Date.now() }));
    };
    document.addEventListener("submit", on, true);
    return () => document.removeEventListener("submit", on, true);
  }, []);
  useEffect(() => {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return;
    const s = JSON.parse(raw) as { path: string; y: number; form: string | null; at: number };
    if (s.path !== path || Date.now() - s.at > 30000) { sessionStorage.removeItem(KEY); return; }
    if (sp.get("err")) { sessionStorage.removeItem(KEY); return; }
    if (!sp.get("ok")) return;
    sessionStorage.removeItem(KEY);
    const go = () => {
      window.scrollTo(0, s.y);
      const row = s.form ? document.querySelector(`[form="${s.form}"]`)?.closest("tr") : null;
      (row?.querySelector<HTMLElement>(".ss-input") ?? row?.querySelector<HTMLElement>("select:not([hidden]), input:not([type=hidden]):not([hidden])"))?.focus({ preventScroll: true });
    };
    requestAnimationFrame(go);
    setTimeout(go, 300);
  }, [path, sp]);
  return null;
}
