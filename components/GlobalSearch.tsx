"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Row = { type: string; label: string; sub: string; href: string };

/**
 * The one search box at the top of every page (UAT, 3 Dec): results show while typing, grouped by kind
 * (customers, cars, enquiries, quotations, job cards, invoices, parts…). Enter opens the highlighted result,
 * or the full Search page when nothing is highlighted.
 */
export function GlobalSearch({ placeholder, children }: { placeholder: string; children?: React.ReactNode }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(-1);
  const box = useRef<HTMLFormElement>(null);
  const router = useRouter();

  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setRows([]); setBusy(false); return; }
    setBusy(true);
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(t)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { rows: [] })).then((j: { rows: Row[] }) => { setRows(j.rows ?? []); setAt(-1); setBusy(false); })
        .catch((e) => { if ((e as Error).name !== "AbortError") { setRows([]); setBusy(false); } });
    }, 220);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [q]);

  useEffect(() => {
    const out = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", out);
    return () => document.removeEventListener("mousedown", out);
  }, []);

  const go = (href: string) => { setOpen(false); setQ(""); router.push(href); };
  const groups = [...new Set(rows.map((r) => r.type))];
  const flat = groups.flatMap((g) => rows.filter((r) => r.type === g));

  return (
    <form ref={box} className="search" action="/search" role="search"
      onSubmit={(e) => { if (at >= 0 && flat[at]) { e.preventDefault(); go(flat[at].href); } else setOpen(false); }}>
      {children}
      <input type="search" name="q" placeholder={placeholder} aria-label="Search" autoComplete="off" value={q}
        role="combobox" aria-expanded={open && q.trim().length >= 2} aria-controls="gs-list"
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((a) => Math.min(a + 1, flat.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setAt((a) => Math.max(a - 1, -1)); }
          else if (e.key === "Escape") setOpen(false);
        }} />
      {open && q.trim().length >= 2 && (
        <div className="gs-drop" id="gs-list" role="listbox">
          {busy && !rows.length && <div className="gs-empty">Searching…</div>}
          {!busy && !rows.length && <div className="gs-empty">Nothing found. Try part of a plate, 4+ digits of a mobile, a name or a document number.</div>}
          {groups.map((g) => (
            <div key={g} className="gs-group"><div className="gs-head">{g}</div>
              {rows.filter((r) => r.type === g).map((r) => {
                const i = flat.indexOf(r);
                return <a key={r.href + r.label} href={r.href} role="option" aria-selected={i === at} className={i === at ? "on" : ""}
                  onMouseEnter={() => setAt(i)} onClick={(e) => { e.preventDefault(); go(r.href); }}>
                  <b>{r.label}</b>{r.sub && <span>{r.sub}</span>}</a>;
              })}
            </div>))}
          {rows.length > 0 && <button type="submit" className="gs-all" onClick={() => setAt(-1)}>See all results for “{q.trim()}”</button>}
        </div>
      )}
    </form>
  );
}
