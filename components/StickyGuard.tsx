"use client";
import { useEffect } from "react";

/**
 * Codex retest, 4 Dec (1280 × 720): the floating Save panel sat over the first work row when the page opened with
 * the line table low on the screen. While the first row would be under the panel, the panel stays in its place
 * below the table; once the row is clear of it (the user scrolls a little), it floats again.
 */
export function StickyGuard({ bar, first }: { bar: string; first: string }) {
  useEffect(() => {
    const el = document.getElementById(bar);
    if (!el) return;
    let raf = 0;
    const check = () => {
      raf = 0;
      const row = document.querySelector<HTMLElement>(first);
      if (!row) { el.classList.remove("unstick"); return; }
      const r = row.getBoundingClientRect();
      const h = el.getBoundingClientRect().height;
      // Under the panel: the row's bottom is in the strip the floating panel covers, and the row is on screen.
      const covered = r.top < window.innerHeight && r.bottom > window.innerHeight - h - 4;
      el.classList.toggle("unstick", covered);
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(check); };
    check();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    const mo = new ResizeObserver(on); mo.observe(document.body);
    return () => { window.removeEventListener("scroll", on); window.removeEventListener("resize", on); mo.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, [bar, first]);
  return null;
}
