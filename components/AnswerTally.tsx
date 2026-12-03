"use client";
import { useEffect, useRef, useState } from "react";

/** Under the customer's answer: how many lines are approved and for how much, before it is recorded (UAT, 3 Dec). */
export function AnswerTally() {
  const ref = useRef<HTMLParagraphElement>(null);
  const [t, setT] = useState({ n: 0, amt: 0, open: 0 });
  useEffect(() => {
    const f = ref.current?.closest("form");
    if (!f) return;
    const calc = () => {
      const radios = [...f.querySelectorAll<HTMLInputElement>('input[type=radio][name^="d_"]')];
      const names = [...new Set(radios.map((r) => r.name))];
      const on = radios.filter((r) => r.checked && r.value === "approved");
      setT({ n: on.length, amt: on.reduce((a, r) => a + Number(r.dataset.amount || 0), 0), open: names.filter((n) => !radios.some((r) => r.name === n && r.checked)).length });
    };
    calc();
    f.addEventListener("change", calc);
    return () => f.removeEventListener("change", calc);
  }, []);
  return <p ref={ref} className="small" style={{ marginTop: 6 }} aria-live="polite">
    <b>{t.n} line{t.n === 1 ? "" : "s"} approved · AED {t.amt.toFixed(2)} incl. VAT</b>{t.open > 0 && <span className="muted"> · {t.open} still to answer</span>}</p>;
}
