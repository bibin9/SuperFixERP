"use client";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

/**
 * One action spot under the lines (UAT, 2 Dec): while something is changed and not saved it shows Save; once
 * saved, the same spot shows the next step (Send on WhatsApp, Record the customer's answer…).
 */
export function SaveSwitch({ form, saved, save, next, saveNote, nextNote, stamp }: {
  /** Changes when the server saved (the record's version): the spot goes back to the next step. */
  stamp?: string;
  form: string; saved: boolean; save: React.ReactNode; next: React.ReactNode; saveNote?: React.ReactNode; nextNote?: React.ReactNode;
}) {
  const [dirty, setDirty] = useState(!saved);
  // Every successful save comes back with a new "done" mark in the address: the spot shows the next step again.
  const done = useSearchParams().get("done");
  useEffect(() => { setDirty(!saved); }, [saved, stamp, done]);
  useEffect(() => {
    const on = (e: Event) => {
      const t = e.target as HTMLInputElement | null;
      if (t && "form" in t && t.form?.id === form && t.type !== "hidden") setDirty(true);
    };
    // Drawing a signature or marking damage changes hidden fields from script: count a press on those too.
    const press = (e: Event) => {
      const t = e.target as Element | null;
      if (t?.closest?.(`#${CSS.escape(form)}`) && t.closest("canvas, svg, button[type=button]")) setDirty(true);
    };
    // Third UAT report, 3 Dec: a field that gets the focus (Tab, a tap) is never left under the sticky Save bar.
    const focus = (e: Event) => {
      const t = e.target as HTMLElement | null;
      const bar = document.getElementById(form);
      if (!t || !bar || bar.contains(t) || getComputedStyle(bar).position !== "sticky" || !t.getBoundingClientRect) return;
      requestAnimationFrame(() => {
        const r = t.getBoundingClientRect(), top = bar.getBoundingClientRect().top;
        if (r.bottom > top - 8 && r.top < top) window.scrollBy({ top: r.bottom - top + 16 });
      });
    };
    document.addEventListener("focusin", focus, true);
    document.addEventListener("input", on, true);
    document.addEventListener("change", on, true);
    document.addEventListener("pointerup", press, true);
    return () => { document.removeEventListener("focusin", focus, true); document.removeEventListener("input", on, true); document.removeEventListener("change", on, true); document.removeEventListener("pointerup", press, true); };
  }, [form]);
  return (
    <>
      <div className="shrink savebtns">{dirty ? save : next}</div>
      {(dirty ? saveNote : nextNote) && <p className="small muted savenote" style={{ margin: "6px 0 0", flexBasis: "100%" }}>{dirty ? saveNote : nextNote}</p>}
    </>
  );
}
