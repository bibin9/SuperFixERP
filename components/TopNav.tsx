"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Icon, iconFor } from "@/components/Icon";
import type { NavGroup } from "@/components/SideNav";

/**
 * Top menu: one button per section (Front office, Workshop ...) across the top bar.
 * Each opens a drop-down with the same screens, icons and counts as the left menu.
 * The section holding the current screen, and the screen itself, are marked in Superfix red.
 */
export function TopNav({ groups }: { groups: NavGroup[] }) {
  const path = usePathname();
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const isActive = (h: string) => { const href = h.split("?")[0]; return (href === "/" ? path === "/" : path === href || path.startsWith(href.split("#")[0] + "/") || path === href.split("#")[0]); };
  // Same rule as the left menu: the most specific match wins.
  const best = groups.flatMap((g) => g.items.filter((i) => !i.href.startsWith("--") && !i.href.includes("?") && isActive(i.href) && !i.href.includes("#")).map((i) => ({ href: i.href, len: i.href.length }))).sort((a, b) => b.len - a.len)[0];
  useEffect(() => {
    setOpen(null);
    const t = document.getElementById("navtoggle") as HTMLInputElement | null;
    if (t) t.checked = false;
  }, [path]);
  // On phones the sections open one at a time, like the left menu: opening the menu shows the current section.
  const hereKey = groups.find((g) => g.items.some((i) => i.href === best?.href))?.key ?? groups[0]?.key ?? null;
  useEffect(() => {
    const t = document.getElementById("navtoggle") as HTMLInputElement | null;
    if (!t) return;
    const onToggle = () => { if (t.checked && window.matchMedia("(max-width: 900px)").matches) setOpen(hereKey); };
    t.addEventListener("change", onToggle);
    return () => t.removeEventListener("change", onToggle);
  }, [hereKey]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <nav className="tnav" aria-label="Main menu" ref={ref}>
      {groups.map((g) => {
        const here = g.items.some((i) => i.href === best?.href);
        const count = g.items.reduce((n, i) => n + (i.badge ?? 0), 0);
        const late = g.items.some((i) => i.badgeText);
        const isOpen = open === g.key;
        return (
          <div key={g.key} className={`tgrp${isOpen ? " open" : ""}${here ? " here" : ""}`}>
            <button type="button" className="grp tbtn" aria-expanded={isOpen} aria-haspopup="true" onClick={() => setOpen(isOpen ? null : g.key)}>
              {g.label}{count || late ? <span className="badge" aria-label="needs attention">{count || "!"}</span> : null}
            </button>
            <div className="tdrop">
              {g.items.map((i) => {
                // A heading inside a section, e.g. "More workshop screens".
                if (i.href.startsWith("--")) return <div key={i.href} className="navsub">{i.label}</div>;
                const on = best?.href === i.href;
                return (
                  <Link key={i.href} href={i.href} className={on ? "on" : undefined} aria-current={on ? "page" : undefined} onClick={() => setOpen(null)}>
                    <Icon name={iconFor(i.href)} /><span>{i.label}</span>
                    {i.badgeText ? <span className="badge">{i.badgeText}</span> : i.badge ? <span className="badge">{i.badge}</span> : null}
                  </Link>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );
}

/** Small "Powered by PROfix" mark for the corner of the top bar. */
export function PoweredBy({ dark = false }: { dark?: boolean }) {
  return (
    <span className={`powered${dark ? " dark" : ""}`} title="This software is powered by PROfix">
      <span className="pw-by">Powered by</span>
      <span className="pw-logo" aria-label="PROfix">
        {/* eslint-disable-next-line @next/next/no-img-element */}<img src="/profix-icon.png" alt="" width={22} height={22} />
        <b>PRO</b><i>fix</i>
      </span>
    </span>
  );
}
