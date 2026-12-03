"use client";
import { useEffect, useRef } from "react";

/**
 * Put inside a bar that floats at the bottom of the screen (UAT, 3 Dec): a field that gets the focus (Tab, a tap)
 * is scrolled so it is never left under the bar.
 */
export function KeepAbove() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const bar = ref.current?.parentElement;
    if (!bar) return;
    const focus = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t || bar.contains(t) || getComputedStyle(bar).position !== "sticky" || !t.getBoundingClientRect) return;
      requestAnimationFrame(() => {
        const r = t.getBoundingClientRect(), top = bar.getBoundingClientRect().top;
        if (r.bottom > top - 8 && r.top < top) window.scrollBy({ top: r.bottom - top + 16 });
      });
    };
    document.addEventListener("focusin", focus, true);
    return () => document.removeEventListener("focusin", focus, true);
  }, []);
  return <span ref={ref} hidden />;
}
