"use client";
import { useEffect, useState } from "react";

/**
 * Codex UAT, 3 Dec: the quick job limit is checked as the lines are typed. Above it (total with VAT), a message shows
 * beside the total with the way to a normal job, and Post is turned off. The server checks the same limit.
 */
export function QuickCap({ form, limit }: { form: string; limit: number }) {
  const [over, setOver] = useState(0);
  useEffect(() => {
    const el = document.querySelector<HTMLElement>(`[data-sum="total"][data-of="${form}"]`);
    if (!el) return;
    const check = () => {
      const t = parseFloat((el.textContent ?? "0").replace(/,/g, "")) || 0;
      setOver(t > limit ? t : 0);
      document.querySelectorAll<HTMLButtonElement>(`button[form="${form}"]`).forEach((b) => { b.disabled = t > limit; });
    };
    check();
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo.disconnect();
  }, [form, limit]);
  if (!over) return <div className="small muted">Up to AED {limit.toFixed(2)} with VAT</div>;
  return <div className="small" style={{ color: "var(--late,#dc2626)" }}>Above the quick job limit of AED {limit.toFixed(2)} (with VAT). <a href="/enquiries/new">Open a normal enquiry</a> instead.</div>;
}
