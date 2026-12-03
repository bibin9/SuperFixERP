"use client";
import { useEffect } from "react";

/**
 * UAT, 3 Dec: "when we are entering any amount it should automatically update the total".
 * A row marked data-live keeps its qty, price and discount in data-qty / data-price / data-disc (and the VAT rate in
 * data-rate); an input with data-f="qty" | "price" | "disc" overrides that value while it is typed. The row's
 * [data-lt] (before VAT), [data-lvat] and [data-ltot] cells, and the [data-sum] cells of its [data-live-scope]
 * (taxable, vat, total), follow as the user types. The server still works out the saved figures on Save.
 */
const num = (s: unknown) => { const n = parseFloat(String(s ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const fmt = (n: number) => n.toLocaleString("en-AE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function rowFigures(tr: HTMLElement) {
  const get = (f: "qty" | "price" | "disc") => {
    const i = tr.querySelector<HTMLInputElement>(`[data-f="${f}"]`) ?? (tr.dataset.lineId ? document.querySelector<HTMLInputElement>(`[data-f="${f}"][data-line="${tr.dataset.lineId}"]`) : null);
    return i ? num(i.value) : num(tr.dataset[f]);
  };
  const net = r2(get("qty") * get("price") - get("disc"));
  const tax = tr.querySelector<HTMLSelectElement>('select[data-f="vat"]');
  const rate = tax ? num(tax.selectedOptions[0]?.dataset.rate) : num(tr.dataset.rate);
  const vat = r2(net * rate);
  return { net, vat, tot: r2(net + vat) };
}

function recalc(scope: HTMLElement) {
  let taxable = 0, vat = 0;
  scope.querySelectorAll<HTMLElement>("tr[data-live]").forEach((tr) => {
    const f = rowFigures(tr);
    const set = (sel: string, v: number) => tr.querySelectorAll(sel).forEach((c) => { c.textContent = fmt(v); });
    set("[data-lt]", f.net); set("[data-lvat]", f.vat); set("[data-ltot]", f.tot);
    // A line not billed or not counted (declined, unticked on the invoice) keeps its own figures but stays out of the sums.
    const tick = tr.querySelector<HTMLInputElement>("input[type=checkbox][data-bill]");
    if (tr.dataset.skip !== undefined || (tick && !tick.checked)) return;
    taxable += f.net; vat += f.vat;
  });
  const sums: Record<string, number> = { taxable: r2(taxable), vat: r2(vat), total: r2(taxable + vat) };
  scope.querySelectorAll<HTMLElement>("[data-sum]").forEach((c) => { const v = sums[c.dataset.sum ?? ""]; if (v !== undefined) c.textContent = fmt(v); });
}

export function LiveTotals() {
  useEffect(() => {
    const on = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t?.matches?.("[data-f], input[type=checkbox][data-bill]")) return;
      const scope = t.closest<HTMLElement>("[data-live-scope]") ?? (t.dataset.scope ? document.getElementById(t.dataset.scope) : null);
      if (scope) recalc(scope);
    };
    document.addEventListener("input", on, true);
    document.addEventListener("change", on, true);
    return () => { document.removeEventListener("input", on, true); document.removeEventListener("change", on, true); };
  }, []);
  return null;
}
