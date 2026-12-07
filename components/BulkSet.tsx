"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Client, 5 Dec: "an option to select in bulk wherever there are multiple items". One small bar of buttons that
 * sets every matching field of its form (or of `scope`) in one press, instead of one row at a time. It only fills
 * the fields: nothing is saved until the form's own button is pressed, and each row can still be changed by hand.
 *
 * kind:
 *  - "select": every <select> whose name starts with `prefix` gets the button's value (if it has that option);
 *    value "@data" takes the select's own data-bulk value (for example the best price on a comparison).
 *  - "radio":  in every radio group whose name starts with `prefix`, the radio with the button's value is checked.
 *  - "check":  every enabled checkbox whose name starts with `prefix` (or equals `name`) is ticked ("on") or cleared ("off").
 *  - "fill":   every enabled input whose name starts with `prefix` gets its full amount ("full": data-full, else its
 *    placeholder), 0 ("zero") or is emptied ("clear").
 * The bar hides itself when fewer than `min` (default 2) fields match, so it shows only where there is a choice.
 */
export type BulkButton = { label: string; value: string };
export function BulkSet({ kind, prefix, name, buttons, scope, min = 2, title, testId }: {
  kind: "select" | "radio" | "check" | "fill"; prefix?: string; name?: string; buttons: BulkButton[];
  scope?: string; min?: number; title?: string; testId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [n, setN] = useState<number | null>(null);
  const [on, setOn] = useState(0);

  const root = (): ParentNode | null => {
    if (!ref.current) return null;
    if (scope) return document.querySelector(scope) ?? document;
    return ref.current.closest("[data-bulk-scope], form") ?? ref.current.parentElement;
  };
  const matches = (el: Element) => {
    const nm = el.getAttribute("name") ?? "";
    return name ? nm === name : !!prefix && nm.startsWith(prefix);
  };
  const fields = (): HTMLElement[] => {
    const r = root();
    if (!r) return [];
    const sel = kind === "select" ? "select" : kind === "radio" ? "input[type=radio]" : kind === "check" ? "input[type=checkbox]" : "input:not([type]),input[type=text],input[type=number]";
    // A field tied to the form by its form="…" attribute (it sits in another row's form) counts as well.
    const formId = r instanceof HTMLFormElement ? r.id : "";
    const extra = formId ? [...document.querySelectorAll<HTMLElement>(`[form="${formId}"]`)].filter((e) => e.matches(sel)) : [];
    return [...new Set([...r.querySelectorAll<HTMLElement>(sel), ...extra])].filter((e) => matches(e) && !(e as HTMLInputElement).disabled);
  };
  const count = () => {
    const f = fields();
    if (kind === "radio") { setN(new Set(f.map((e) => e.getAttribute("name"))).size); setOn(new Set(f.filter((e) => (e as HTMLInputElement).checked).map((e) => e.getAttribute("name"))).size); }
    else { setN(f.length); setOn(kind === "check" ? f.filter((e) => (e as HTMLInputElement).checked).length : 0); }
  };
  useEffect(() => {
    count();
    const r = root();
    const target = r instanceof HTMLElement ? r : document;
    target.addEventListener("change", count);
    document.addEventListener("change", count);
    return () => { target.removeEventListener("change", count); document.removeEventListener("change", count); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fire = (el: HTMLElement) => { el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  const apply = (value: string) => {
    for (const el of fields()) {
      if (kind === "select") {
        const s = el as HTMLSelectElement;
        const v = value === "@data" ? s.dataset.bulk ?? "" : value;
        if ([...s.options].some((o) => o.value === v && !o.disabled) && s.value !== v) { s.value = v; fire(s); }
      } else if (kind === "radio") {
        const i = el as HTMLInputElement;
        if (i.value === value && !i.checked) { i.checked = true; fire(i); }
      } else if (kind === "check") {
        const i = el as HTMLInputElement;
        const want = value === "on";
        if (i.checked !== want) { i.checked = want; fire(i); }
      } else {
        const i = el as HTMLInputElement;
        const v = value === "full" ? i.dataset.full ?? i.placeholder ?? "" : value === "zero" ? "0" : "";
        if (i.value !== v) { i.value = v; fire(i); }
      }
    }
    count();
  };

  const hidden = n !== null && n < min;
  return (
    <div ref={ref} className="bulkset no-print" data-testid={testId ?? "bulk-set"} style={hidden ? { display: "none" } : { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", margin: "4px 0 8px" }} role="group" aria-label={title ?? "Set all at once"}>
      {title !== "" && <span className="small muted">{title ?? "All at once:"}</span>}
      {buttons.map((b) => <button key={b.value + b.label} type="button" className="btn ghost sm shrink" onClick={() => apply(b.value)}>{b.label}</button>)}
      {kind === "check" && n !== null && title !== "" && <span className="small muted" aria-live="polite">{on} of {n} ticked</span>}
      {kind === "radio" && n !== null && <span className="small muted" aria-live="polite">{on} of {n} answered</span>}
    </div>
  );
}
