"use client";
import { ScanBox } from "@/components/ScanBox";
import { useState } from "react";

/** Repeating form rows (item + quantity) with an "Add another" button. Field names repeat, so the server reads them with getAll. */
export function LineRows({ items, qtyName, qtyLabel, qtyHint }: { items: { id: string; part_no: string; description: string; brand?: string | null; codes?: string }[]; qtyName: string; qtyLabel: string; qtyHint?: string }) {
  // Line check, 3 Dec: a row added by mistake can be taken off again; rows are numbered so the list reads 1, 2, 3.
  const [rows, setRows] = useState([0]);
  const [next, setNext] = useState(1);
  return (
    <>
      {rows.map((key, i) => (
        <div key={key} data-scan-scope><ScanBox />
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div className="field"><label>Part {rows.length > 1 ? i + 1 : ""}</label><select name="item_id" defaultValue=""><option value="">Choose a part</option>{items.map((x) => <option key={x.id} value={x.id} data-codes={x.codes}>{x.part_no} · {x.description}{x.brand ? ` · ${x.brand}` : ""}</option>)}</select></div>
          <div className="field shrink" style={{ width: 140 }}><label>{qtyLabel}</label><input name={qtyName} inputMode="decimal" placeholder={qtyHint} /></div>
          {rows.length > 1 && <div className="shrink"><button type="button" className="iconbtn" aria-label={`Remove part ${i + 1}`} title="Remove this part" onClick={() => setRows(rows.filter((k) => k !== key))}>✕</button></div>}
        </div></div>
      ))}
      <button type="button" className="btn ghost sm" onClick={() => { setRows([...rows, next]); setNext(next + 1); }}>Add another part</button>
    </>
  );
}
