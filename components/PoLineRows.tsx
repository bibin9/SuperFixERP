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
  // Client, 7 Dec ("purchase other than stock items should have an option"): each line is a stock part or a
  // non-stock purchase (a service such as painting, a non-stock or service item, or anything described).
  const [kind, setKind] = useState<Record<number, "stock" | "non_stock">>({});
  const NON = ["non_stock", "service"];
  const addRow = (k: "stock" | "non_stock") => { setRows([...rows, next]); setKind((o) => ({ ...o, [next]: k })); setNext(next + 1); };
  const [vals, setVals] = useState<Record<number, { q?: string; p?: string; t?: string }>>({});
  const rate = (code?: string) => Number(taxCodes.find((t) => t.code === (code || "SR"))?.rate ?? 0);
  const amt = (k: number) => { const v = vals[k] ?? {}; const n = Number(v.q) * Number(v.p); return isFinite(n) && n > 0 ? n * (1 + rate(v.t)) : 0; };
  const set = (k: number, f: "q" | "p" | "t", v: string) => setVals((o) => ({ ...o, [k]: { ...o[k], [f]: v } }));
  const total = rows.reduce((s, k) => s + amt(k), 0);
  return (
    <div className="po-lines">
      {rows.map((key, i) => (
        <div key={key} data-scan-scope>{(kind[key] ?? "stock") === "non_stock" && <div className="small muted" style={{ marginBottom: 4 }}>Non-stock line {i + 1}: received without a stock movement (an expense, or the job&apos;s cost), then billed.</div>}<ScanBox />
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div className="field shrink" style={{ width: 210 }}><label>Line type</label><select data-testid="po-line-kind" aria-label={`Line type ${i + 1}`} value={kind[key] ?? "stock"} data-search="off" data-add="off" onChange={(e) => setKind((o) => ({ ...o, [key]: e.target.value as "stock" | "non_stock" }))}>
            <option value="stock">Stock part</option><option value="non_stock">Non-stock / service</option></select></div>
          {(kind[key] ?? "stock") === "stock"
            ? <div className="field" style={{ flex: 3 }}><label>Part {rows.length > 1 ? i + 1 : ""}</label><select key="stock" name="item_id" defaultValue=""><option value="">Choose a part</option>{items.filter((x) => x.item_type !== "service").map((x) => <option key={x.id} value={x.id} data-codes={x.codes}>{x.part_no} · {x.description}{x.brand ? ` · ${x.brand}` : ""}{x.item_type === "non_stock" ? " · non-stock" : ""}</option>)}</select></div>
            : <div className="field" style={{ flex: 3 }}><label>Non-stock item (optional)</label><select key="non" name="item_id" defaultValue="" data-add="off"><option value="">None: describe it</option>{items.filter((x) => NON.includes(x.item_type ?? "")).map((x) => <option key={x.id} value={x.id} data-codes={x.codes}>{x.part_no} · {x.description}{x.item_type === "service" ? " · service" : " · non-stock"}</option>)}</select></div>}
          {/* Client, 7 Dec: an order of non-inventory lines only (e.g. "Painting"): leave the part empty and describe it. */}
          <div className="field" style={{ flex: 2 }}><label>{(kind[key] ?? "stock") === "stock" ? "Or describe it (not a stock item)" : "What is bought"}</label><input name="description" placeholder={(kind[key] ?? "stock") === "stock" ? "e.g. Painting" : "e.g. Painting, towing, labour, local purchase"} /></div>
          <div className="field shrink" style={{ width: 110 }}><label>Quantity</label><input name="qty" inputMode="decimal" onChange={(e) => set(key, "q", e.target.value)} /></div>
          {cost && <div className="field shrink" style={{ width: 130 }}><label>Unit price (AED)</label><input name="unit_price" inputMode="decimal" onChange={(e) => set(key, "p", e.target.value)} /></div>}
          <div className="field shrink" style={{ width: 100 }}><label>Tax</label><select name="vat_code" defaultValue="SR" data-search="off" data-add="off" onChange={(e) => set(key, "t", e.target.value)}>{taxCodes.map((t) => <option key={t.code} value={t.code}>{t.code}</option>)}</select></div>
          {cost && <div className="field shrink num" style={{ width: 110 }}><label>Incl. VAT</label><div style={{ padding: "8px 0" }}>{amt(key) ? amt(key).toFixed(2) : "—"}</div></div>}
          {rows.length > 1 && <div className="shrink"><button type="button" className="iconbtn" aria-label={`Remove part ${i + 1}`} title="Remove this part" onClick={() => setRows(rows.filter((k) => k !== key))}>✕</button></div>}
        </div></div>
      ))}
      <div className="row" style={{ alignItems: "center" }}>
        <div className="shrink"><button type="button" className="btn ghost sm" onClick={() => addRow("stock")}>Add another part</button></div>
        <div className="shrink"><button type="button" className="btn ghost sm" data-testid="po-add-nonstock" onClick={() => addRow("non_stock")}>+ Add non-stock line</button></div>
        {cost && <div className="small" style={{ marginLeft: "auto" }}>Order total incl. VAT: <b>AED {total.toFixed(2)}</b></div>}
      </div>
    </div>
  );
}
