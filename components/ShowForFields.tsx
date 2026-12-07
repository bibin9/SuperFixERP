"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Client, 7 Dec ("select inventory and non-inventory accordingly, fields should change"): inside one master form,
 * a field marked data-show-field / data-show-values is shown only while that other field holds one of the values.
 * A hidden field keeps what it holds. For the item master it also puts an Inventory / Non-inventory choice first,
 * which narrows the Item type to its own kinds (Stock item, Consumable / Non-stock, Service item).
 */
const GROUPS: Record<string, { label: string; types: string[]; note: string }> = {
  inventory: { label: "Inventory", types: ["stock", "consumable"], note: "Kept in stock: received into the store, counted, issued to jobs." },
  non_inventory: { label: "Non-inventory", types: ["non_stock", "service"], note: "Never in stock: bought and charged straight to its expense account (or to the job), with no stock movement." },
};
const groupOf = (t: string) => (GROUPS.non_inventory.types.includes(t) ? "non_inventory" : "inventory");

export function ShowForFields({ kindSwitch }: { kindSwitch?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState<string>("inventory");
  const form = () => ref.current?.closest("form") ?? null;
  const apply = () => {
    const f = form();
    if (!f) return;
    f.querySelectorAll<HTMLElement>("[data-show-field]").forEach((el) => {
      const src = f.querySelector<HTMLSelectElement | HTMLInputElement>(`[name="${el.dataset.showField}"]`);
      const ok = (el.dataset.showValues ?? "").split(",").includes(src?.value ?? "");
      el.style.display = ok ? "" : "none";
      el.setAttribute("aria-hidden", ok ? "false" : "true");
    });
  };
  const typeSel = () => form()?.querySelector<HTMLSelectElement>('select[name="item_type"]') ?? null;
  const narrow = (k: string) => {
    const s = typeSel();
    if (!s) return;
    const types = GROUPS[k].types;
    for (const o of Array.from(s.options)) if (o.value) { o.hidden = !types.includes(o.value); o.disabled = !types.includes(o.value); }
    if (!types.includes(s.value)) { s.value = types[0]; s.dispatchEvent(new Event("change", { bubbles: true })); }
  };
  useEffect(() => {
    const f = form();
    if (!f) return;
    if (kindSwitch) { const s = typeSel(); const k = groupOf(s?.value || "stock"); setKind(k); narrow(k); }
    apply();
    const on = () => apply();
    f.addEventListener("change", on);
    f.addEventListener("input", on);
    return () => { f.removeEventListener("change", on); f.removeEventListener("input", on); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!kindSwitch) return <div ref={ref} hidden />;
  return (
    <div ref={ref} className="field" style={{ flexBasis: "100%" }} data-testid="item-kind">
      <label>Inventory or non-inventory</label>
      <div className="row" style={{ gap: 16, alignItems: "center" }}>
        {Object.entries(GROUPS).map(([k, g]) => (
          <label key={k} className="shrink" style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: kind === k ? 600 : 400 }}>
            <input type="radio" name="$item_kind" value={k} checked={kind === k} style={{ width: "auto", minHeight: 0 }}
              onChange={() => { setKind(k); narrow(k); apply(); }} />{g.label}
          </label>
        ))}
      </div>
      <div className="small muted">{GROUPS[kind].note}</div>
    </div>
  );
}
