"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";

/**
 * Recent documents (client, 4 Dec: "like Recent Documents in Excel or Word"): every document a person opens
 * (a job card, purchase order, bill, voucher, invoice, customer ...) is remembered on this device, per user, newest
 * first, at most 15. The "Recent" button in the top bar lists them; one click opens the document again.
 */
const MAX = 15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND: [RegExp, string][] = [
  [/^\/purchasing\/bills\//, "Supplier bill"], [/^\/purchasing\/rfq\//, "Price request"], [/^\/purchasing\/claims\//, "Warranty claim"], [/^\/purchasing\//, "Purchase order"],
  [/^\/stock\/transfers\//, "Transfer order"], [/^\/stock\/items\//, "Item"], [/^\/stock\/adjustments\//, "Stock adjustment"], [/^\/stock\/counts\//, "Stock count"],
  [/^\/accounts\/vouchers\//, "Voucher"], [/^\/accounts\/journal\//, "Journal"], [/^\/accounts\//, "Accounts"],
  [/^\/jobs\//, "Job card"], [/^\/enquiries\//, "Enquiry"], [/^\/quotations\//, "Quotation"], [/^\/invoices\//, "Invoice"], [/^\/billing\//, "Billing"],
  [/^\/customers\//, "Customer"], [/^\/vehicles\//, "Vehicle"], [/^\/hr\//, "HR"], [/^\/payroll\//, "Payroll"], [/^\/complaints\//, "Complaint"],
];
type Doc = { href: string; title: string; kind: string; at: number };

export const isDocPath = (p: string) => p.split("/").some((s) => UUID.test(s));

export function RecentDocs({ user }: { user: string }) {
  const path = usePathname();
  const key = `sf.recentdocs.${user}`;
  const [docs, setDocs] = useState<Doc[]>([]);
  const ref = useRef<HTMLDetailsElement>(null);
  const read = (): Doc[] => { try { const v = JSON.parse(localStorage.getItem(key) ?? "[]"); return Array.isArray(v) ? v.filter((d) => d && typeof d.href === "string") : []; } catch { return []; } };

  useEffect(() => {
    if (ref.current) ref.current.open = false;
    if (!isDocPath(path)) return;
    // The page title (its heading) names the document, e.g. "Purchase order YAS-PO-0012".
    const t = setTimeout(() => {
      const h = document.querySelector("main h1")?.textContent?.trim();
      if (!h) return;
      const kind = KIND.find(([r]) => r.test(path))?.[1] ?? "Document";
      const list = [{ href: path, title: h.slice(0, 90), kind, at: Date.now() }, ...read().filter((d) => d.href !== path)].slice(0, MAX);
      try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* storage full or blocked */ }
    }, 400);
    return () => clearTimeout(t);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const away = (e: MouseEvent) => { if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false; };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  const when = (at: number) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" }).format(new Date(at));
  return (
    <details className="who-menu recent-docs" ref={ref} onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) setDocs(read()); }}>
      <summary className="btn ghost sm" aria-label="Recently opened documents" title="Recently opened documents"><Icon name="clock" size={16} /> Recent</summary>
      <div className="who-pop rd-pop">
        <div className="rd-h"><b>Recently opened</b>{docs.length > 0 && <button type="button" className="rd-clear" onClick={() => { localStorage.removeItem(key); setDocs([]); }}>Clear</button>}</div>
        {docs.length ? docs.map((d) => (
          <Link key={d.href} href={d.href} onClick={() => { if (ref.current) ref.current.open = false; }}>
            <span className="rd-t">{d.title}</span><span className="rd-s">{d.kind} · {when(d.at)}</span>
          </Link>
        )) : <p className="small muted" style={{ padding: "8px 12px" }}>Documents you open (job cards, orders, bills, vouchers, invoices…) show here.</p>}
      </div>
    </details>
  );
}
