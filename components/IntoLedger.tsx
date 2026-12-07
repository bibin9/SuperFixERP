"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Client, 7 Dec ("Bank and Cash ledgers ... wherever payments are collecting"): the ledger a cash or bank-transfer
 * payment goes into. Cash shows the Cash-in-hand ledgers, a bank transfer the Bank ledgers; a card or cheque keeps
 * its clearing account, so the field is hidden. Left on "Usual account" the payment posts exactly as before.
 */
export type LedgerChoice = { id: string; label: string; kind: "cash" | "bank"; usual: boolean };
export type MethodEvent = { code: string; posting_event?: string };

const kindOf = (ev?: string) => (ev === "cash_drawer" ? "cash" : ev === "bank" ? "bank" : null);

export function LedgerSelect({ ledgers, event, name = "into_account_id" }: { ledgers: LedgerChoice[]; event?: string; name?: string }) {
  const kind = kindOf(event);
  if (!kind) return null;
  const list = ledgers.filter((l) => l.kind === kind);
  if (list.length < 2) return null;
  return (
    <div className="field"><label>{kind === "cash" ? "Received into (cash ledger)" : "Received into (bank ledger)"}</label>
      <select name={name} defaultValue="" key={kind} data-search="off" data-add="off">
        <option value="">Usual account{list.find((l) => l.usual) ? ` (${list.find((l) => l.usual)!.label})` : ""}</option>
        {list.filter((l) => !l.usual).map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
      </select></div>
  );
}

/** For forms with a plain Method select: follows the method chosen in the same form. */
export function IntoLedgerFor({ ledgers, methods, methodName = "method", name = "into_account_id" }: { ledgers: LedgerChoice[]; methods: MethodEvent[]; methodName?: string; name?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [code, setCode] = useState<string>("");
  useEffect(() => {
    const form = ref.current?.closest("form");
    const sel = form?.querySelector<HTMLSelectElement>(`select[name="${methodName}"]`);
    if (!sel) return;
    setCode(sel.value);
    const on = () => setCode(sel.value);
    sel.addEventListener("change", on);
    return () => sel.removeEventListener("change", on);
  }, [methodName]);
  const ev = methods.find((m) => m.code === code)?.posting_event;
  return <><span ref={ref} hidden />{<LedgerSelect ledgers={ledgers} event={ev} name={name} />}</>;
}
