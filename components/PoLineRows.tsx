"use client";
import { ScanBox } from "@/components/ScanBox";
import { useState } from "react";

/**
 * Lines of a new purchase order on the first form (client, 4 Dec: "like the transfer order"): part, quantity,
 * unit price and tax, with "Add another part" and a remove button. Field names repeat; the server reads them with getAll.
 */
export function PoLineRows({ items, taxCodes, cost = true }: { items: { id: string; part_no: string; description: string; brand?: string | null; codes?: string; item_type?: string }[]; taxCodes: { code: string; rate: string | number }[]; cost?: boolean }) {
  const [rows, setRows] = useState([0]);
  const [next, setNext] = useState(1);
  const [vals, setVals] = useState<Record<number, { q?: string; p?: string; t?: string }>>({});
  const rate = (code?: string) => Number(taxCodes.find((t) => t.code === (code || "SR"))?.rate ?? 0);
  const amt = (k: number) => { const v = vals[k] ?? {}; const n = Number(v.q) * Number(v.p); return isFinite(n) && n > 0 ? n * (1 + rate(v.t)) : 0; };
  const set = (k: number, f: "q" | "p" | "t", v: string) => setVals((o) => ({ ...o, [k]: { ...o[k], [f]: v } }));
  const total = rows.reduce((s, k) => s + amt(k), 0);
  return (
    <div className="po-lines">
      {rows.map((key, i) => (
        <div key={key} data-scan-scope><ScanBox />
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div className="field" style={{ flex: 3 }}><label>Part {rows.length > 1 ? i + 1 : ""}</label><select name="item_id" defaultValue=""><option value="">Choose a part</option>{items.filter((x) => x.item_type !== "service").map((x) => <option key={x.id} value={x.id} data-codes={x.codes}>{x.part_no} · {x.description}{x.brand ? ` · ${x.brand}` : ""}</option>)}</select></div>
          {/* Client, 7 Dec: an order of non-inventory lines only (e.g. "Painting"): leave the part empty and describe it. */}
          <div className="field" style={{ flex: 2 }}><label>Or describe it (not a stock item)</label><input name="description" placeholder="e.g. Painting" /></div>
          <div className="field shrink" style={{ width: 110 }}><label>Quantity</label><input name="qty" inputMode="decimal" onChange={(e) => set(key, "q", e.target.value)} /></div>
          {cost && <div className="field shrink" style={{ width: 130 }}><label>Unit price (AED)</label><input name="unit_price" inputMode="decimal" onChange={(e) => set(key, "p", e.target.value)} /></div>}
          <div className="field shrink" style={{ width: 100 }}><label>Tax</label><select name="vat_code" defaultValue="SR" data-search="off" data-add="off" onChange={(e) => set(key, "t", e.target.value)}>{taxCodes.map((t) => <option key={t.code} value={t.code}>{t.code}</option>)}</select></div>
          {cost && <div className="field shrink num" style={{ width: 110 }}><label>Incl. VAT</label><div style={{ padding: "8px 0" }}>{amt(key) ? amt(key).toFixed(2) : "—"}</div></div>}
          {rows.length > 1 && <div className="shrink"><button type="button" className="iconbtn" aria-label={`Remove part ${i + 1}`} title="Remove this part" onClick={() => setRows(rows.filter((k) => k !== key))}>✕</button></div>}
        </div></div>
      ))}
      <div className="row" style={{ alignItems: "center" }}>
        <div className="shrink"><button type="button" className="btn ghost sm" onClick={() => { setRows([...rows, next]); setNext(next + 1); }}>Add another part</button></div>
        {cost && <div className="small" style={{ marginLeft: "auto" }}>Order total incl. VAT: <b>AED {total.toFixed(2)}</b></div>}
      </div>
    </div>
  );
}
