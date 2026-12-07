"use client";
import { useState } from "react";
import { LedgerSelect, type LedgerChoice } from "./IntoLedger";

/**
 * Client, 5 Dec: how the customer paid. The first line keeps the field names the payment form always had
 * (method, amount, reference, cheque_*), so a single payment is recorded exactly as before. A card payment also
 * asks for the card type and the last 4 digits (the approval code is the reference), to match it to the bank's
 * settlement. "Split the payment" adds more lines (p2_*, p3_* …) for part cash, part card and so on; each line
 * becomes its own receipt, posted to its own account.
 */
export type PayMethod = { code: string; name: string; needs_reference?: boolean; posting_event?: string };
type Line = { key: number; method: string; amount: string };

const MAX = 5;
const isCard = (m?: PayMethod) => m?.posting_event === "card_clearing";
const isCheque = (m?: PayMethod) => m?.posting_event === "pdc_received";
const refLabel = (m?: PayMethod) => (isCard(m) ? "Approval code" : m?.posting_event === "bank" ? "Transfer reference" : "Reference");
const refHint = (m?: PayMethod) => (isCard(m) ? "Approval or slip number from the card machine" : m?.posting_event === "bank" ? "Bank transfer reference" : "Card slip or transfer reference");
const num = (v: string) => { const n = Number(String(v).replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const aed = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function CardFields({ prefix, cardTypes }: { prefix: string; cardTypes: { code: string; name_en: string }[] }) {
  return (
    <>
      <div className="field"><label>Card type</label>
        <select name={`${prefix}card_type`} defaultValue=""><option value="">Choose the card</option>{cardTypes.map((c) => <option key={c.code} value={c.code}>{c.name_en}</option>)}</select></div>
      <div className="field"><label>Last 4 digits</label>
        <input name={`${prefix}card_last4`} inputMode="numeric" maxLength={4} pattern="[0-9]{4}" placeholder="e.g. 4821" title="The last 4 digits printed on the card slip" /></div>
    </>
  );
}

export function PaymentLines({ methods, cardTypes, open, ledgers = [] }: { methods: PayMethod[]; cardTypes: { code: string; name_en: string }[]; open: string; ledgers?: LedgerChoice[] }) {
  const first = methods[0]?.code ?? "";
  const [m1, setM1] = useState(first);
  const [a1, setA1] = useState(open);
  const [more, setMore] = useState<Line[]>([]);
  const [seq, setSeq] = useState(2);
  const pm = (code: string) => methods.find((m) => m.code === code);
  const total = num(a1) + more.reduce((s, l) => s + num(l.amount), 0);
  const left = num(open) - total;

  const add = () => {
    if (more.length + 1 >= MAX) return;
    const used = new Set([m1, ...more.map((l) => l.method)]);
    const method = methods.find((m) => !used.has(m.code))?.code ?? first;
    setMore([...more, { key: seq, method, amount: left > 0 ? left.toFixed(2) : "" }]);
    setSeq(seq + 1);
  };
  const set = (key: number, patch: Partial<Line>) => setMore(more.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <div data-testid="payment-lines">
      <div className="row">
        <div className="field"><label>Method</label>
          <select name="method" value={m1} onChange={(e) => setM1(e.target.value)}>{methods.map((m) => <option key={m.code} value={m.code}>{m.name}{m.needs_reference ? " (reference needed)" : ""}</option>)}</select></div>
        <div className="field"><label>Amount (AED)</label><input name="amount" value={a1} onChange={(e) => setA1(e.target.value)} inputMode="decimal" /></div>
        <div className="field"><label>{refLabel(pm(m1))}</label><input name="reference" placeholder={refHint(pm(m1))} /></div>
        {isCard(pm(m1)) && <CardFields prefix="" cardTypes={cardTypes} />}
        <LedgerSelect ledgers={ledgers} event={pm(m1)?.posting_event} />
      </div>
      <details open={isCheque(pm(m1)) || undefined}><summary className="small">Cheque details (needed for a cheque)</summary>
        <div className="row">
          <div className="field"><label>Cheque number</label><input name="cheque_no" /></div>
          <div className="field"><label>Bank</label><input name="cheque_bank" /></div>
          <div className="field"><label>Cheque date</label><input name="cheque_date" type="date" /></div>
        </div>
      </details>

      {more.map((l, k) => {
        const p = `p${k + 2}_`;
        const m = pm(l.method);
        return (
          <div key={l.key} className="payline" data-testid="payment-line" style={{ borderTop: "1px dashed var(--line, #ddd)", marginTop: 8, paddingTop: 8 }}>
            <div className="row" style={{ alignItems: "flex-end" }}>
              <div className="field"><label>Method {k + 2}</label>
                <select name={`${p}method`} value={l.method} onChange={(e) => set(l.key, { method: e.target.value })}>{methods.map((x) => <option key={x.code} value={x.code}>{x.name}{x.needs_reference ? " (reference needed)" : ""}</option>)}</select></div>
              <div className="field"><label>Amount (AED)</label><input name={`${p}amount`} value={l.amount} onChange={(e) => set(l.key, { amount: e.target.value })} inputMode="decimal" /></div>
              <div className="field"><label>{refLabel(m)}</label><input name={`${p}reference`} placeholder={refHint(m)} /></div>
              <LedgerSelect ledgers={ledgers} event={m?.posting_event} name={`${p}into_account_id`} />
              <div className="shrink"><button type="button" className="btn ghost sm" onClick={() => setMore(more.filter((x) => x.key !== l.key))}>Remove</button></div>
            </div>
            {isCard(m) && <div className="row"><CardFields prefix={p} cardTypes={cardTypes} /></div>}
            {isCheque(m) && <div className="row">
              <div className="field"><label>Cheque number</label><input name={`${p}cheque_no`} /></div>
              <div className="field"><label>Bank</label><input name={`${p}cheque_bank`} /></div>
              <div className="field"><label>Cheque date</label><input name={`${p}cheque_date`} type="date" /></div>
            </div>}
          </div>
        );
      })}

      <div className="row" style={{ alignItems: "center", marginTop: 6 }}>
        {more.length + 1 < MAX && <div className="shrink"><button type="button" className="btn ghost sm" onClick={add}>+ Split the payment (another method)</button></div>}
        {more.length > 0 && <div className="small" data-testid="split-total">
          Paying <b>AED {aed(total)}</b> of AED {aed(num(open))} open
          {left > 0.004 ? <> · <b>AED {aed(left)}</b> still open after this</> : left < -0.004 ? <> · AED {aed(-left)} kept on the customer&apos;s account</> : <> · settles the invoice</>}
        </div>}
      </div>
    </div>
  );
}
