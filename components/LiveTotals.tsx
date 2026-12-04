"use client";
import { useEffect } from "react";

/**
 * UAT, 3 Dec: "when we are entering any amount it should automatically update the total".
 * A row marked data-live keeps its qty, price and discount in data-qty / data-price / data-disc (and the VAT rate in
 * data-rate); an input with data-f="qty" | "price" | "disc" overrides that value while it is typed. The row's
 * [data-lt] (before VAT), [data-lvat] and [data-ltot] cells, and the [data-sum] cells of its [data-live-scope]
 * (taxable, vat, total), follow as the user types. An input[data-f="tdisc"] in the scope is a discount on the whole total. The server still works out the saved figures on Save.
 */
const num = (s: unknown) => { const n = parseFloat(String(s ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const fmt = (n: number) => n.toLocaleString("en-AE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function rowFigures(tr: HTMLElement) {
  const get = (f: "qty" | "price" | "disc") => {
    const i = tr.querySelector<HTMLInputElement>(`[data-f="${f}"]`) ?? (tr.dataset.lineId ? document.querySelector<HTMLInputElement>(`[data-f="${f}"][data-line="${tr.dataset.lineId}"]`) : null);
    if (i && i.value.trim() !== "") return num(i.value);
    // Quick job: an empty qty or price takes the picked service's or part's own (standard hours or 1, list price).
    const o = tr.querySelector<HTMLSelectElement>('select[data-f="pick"]')?.selectedOptions[0];
    if (o?.value && f !== "disc") return f === "qty" ? num(o.dataset.qty ?? 1) || 1 : num(o.dataset.price);
    if (i && f === "qty" && tr.querySelector('[data-f="typed"]')) return (tr.querySelector<HTMLInputElement>('[data-f="typed"]')!.value.trim() ? 1 : 0);
    return i ? num(i.value) : num(tr.dataset[f]);
  };
  const net = r2(get("qty") * get("price") - get("disc"));
  const tax = tr.querySelector<HTMLSelectElement>('select[data-f="vat"]');
  const rate = tax ? num(tax.selectedOptions[0]?.dataset.rate) : num(tr.dataset.rate);
  const vat = r2(net * rate);
  return { net, vat, tot: r2(net + vat) };
}

export function recalc(scope: HTMLElement) {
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
  // UAT, 3 Dec: a discount on the whole total (invoice) comes off the taxable amount; the VAT follows it.
  const td = Math.min(num(scope.querySelector<HTMLInputElement>('input[data-f="tdisc"]')?.value), r2(taxable));
  if (td > 0 && taxable > 0) { vat = vat * (taxable - td) / taxable; taxable -= td; }
  const sums: Record<string, number> = { taxable: r2(taxable), vat: r2(vat), total: r2(taxable + vat) };
  const outside = scope.id ? [...document.querySelectorAll<HTMLElement>(`[data-sum][data-of="${scope.id}"]`)] : [];
  [...scope.querySelectorAll<HTMLElement>("[data-sum]"), ...outside].forEach((c) => { const v = sums[c.dataset.sum ?? ""]; if (v !== undefined) c.textContent = fmt(v); });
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

/** Works the totals out once when the page opens (a form brought back after an error already has lines). */
export function LiveInit({ scope }: { scope: string }) {
  useEffect(() => { const el = document.getElementById(scope); if (el) recalc(el); }, [scope]);
  return null;
}
