"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setMyMenuAction } from "@/app/actions";

/** In the name menu: the person picks the menu at the top or on the left for themselves. */
export function MenuChoice({ mine, company }: { mine: "top" | "left" | null; company: "top" | "left" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState("");
  const now = mine ?? company;
  const pick = (v: "top" | "left") => start(async () => {
    setErr("");
    const r = await setMyMenuAction(v);
    if (!r.ok) setErr(r.error ?? "Could not save."); else router.refresh();
  });
  return (
    <div className="menuchoice" role="group" aria-label="Menu position">
      <span className="small muted">Menu</span>
      <div className="seg">
        <button type="button" className={now === "top" ? "on" : ""} aria-pressed={now === "top"} disabled={pending} onClick={() => pick("top")}>Top</button>
        <button type="button" className={now === "left" ? "on" : ""} aria-pressed={now === "left"} disabled={pending} onClick={() => pick("left")}>Left</button>
      </div>
      {err && <span className="field-err">{err}</span>}
    </div>
  );
}
