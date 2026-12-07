"use client";
import { useState } from "react";

type Svc = { id: string; name_en: string; labour_rate: string | null };
type Item = { id: string; part_no: string; description: string; brand?: string | null; list_price: string };
type Row = { key: number; kind: string; ref: string; qty: string; price: string };

/**
 * The lines of a service bundle (UAT, 2 Dec): add a service or a part, change its quantity or price, or take it
 * out with ×. An empty price uses the service's labour rate or the part's list price.
 */
export function BundleLines({ services, items, initial }: { services: Svc[]; items: Item[]; initial: Omit<Row, "key">[] }) {
  const [rows, setRows] = useState<Row[]>(() => (initial.length ? initial : [{ kind: "labour", ref: "", qty: "1", price: "" }]).map((r, i) => ({ ...r, key: i })));
  const [next, setNext] = useState(initial.length + 1);
  const set = (k: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === k ? { ...r, ...p } : r)));
  const add = (kind: string) => { setRows((rs) => [...rs, { key: next, kind, ref: "", qty: "1", price: "" }]); setNext(next + 1); };
  const listPrice = (r: Row) => r.kind === "labour" ? services.find((s) => s.id === r.ref)?.labour_rate : items.find((i) => i.id === r.ref)?.list_price;
  return (
    <>
      <div className="tablewrap"><table className="linetable">
        <thead><tr><th>#</th><th>Labour or part</th><th>Service or part</th><th className="num">Qty</th><th className="num">Price (AED)</th><th><span className="vh">Remove</span></th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={r.key}><td>{i + 1}</td>
            <td><select name="l_kind" value={r.kind} onChange={(e) => set(r.key, { kind: e.target.value, ref: "", price: "" })} aria-label={`Line ${i + 1} type`} data-search="off">
              <option value="labour">Labour</option><option value="part">Part</option></select></td>
            <td style={{ minWidth: 280 }}><select key={r.kind} name="l_ref" value={r.ref} onChange={(e) => set(r.key, { ref: e.target.value })} required aria-label={`Line ${i + 1} service or part`} data-search="on"
              data-add={r.kind === "labour" ? "services" : "items"}>
              <option value="">{r.kind === "labour" ? "Choose the service" : "Choose the part"}</option>
              {r.kind === "labour" ? services.map((s) => <option key={s.id} value={s.id}>{s.name_en}</option>) : items.map((p) => <option key={p.id} value={p.id}>{p.part_no} · {p.description}{p.brand ? ` · ${p.brand}` : ""}</option>)}
            </select></td>
            <td className="num"><input name="l_qty" value={r.qty} onChange={(e) => set(r.key, { qty: e.target.value })} inputMode="decimal" style={{ width: 80 }} aria-label={`Line ${i + 1} quantity`} /></td>
            <td className="num"><input name="l_price" value={r.price} onChange={(e) => set(r.key, { price: e.target.value })} inputMode="decimal" style={{ width: 110 }} placeholder={listPrice(r) ?? "list price"}
              title={r.kind === "labour" ? "Per hour. Empty uses the service's labour rate." : "Each. Empty uses the part's list price."} aria-label={`Line ${i + 1} price`} /></td>
            <td><button type="button" className="btn ghost sm" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`Remove line ${i + 1}`} disabled={rows.length === 1}>Remove</button></td></tr>
        ))}</tbody>
      </table></div>
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <button type="button" className="btn ghost sm shrink" onClick={() => add("labour")}>+ Add a service</button>
        <button type="button" className="btn ghost sm shrink" onClick={() => add("part")}>+ Add a part</button>
      </div>
      <p className="small muted">Labour price is per hour; leave Price empty to use the service&apos;s labour rate or the part&apos;s list price.</p>
    </>
  );
}
