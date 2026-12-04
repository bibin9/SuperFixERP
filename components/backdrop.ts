"use client";
import { useRef } from "react";

/**
 * UAT, 4 Dec ("in a popup, if we select anything it closes"): a popup closes on a click outside it only when the
 * press started outside it too, and the pointer really is outside its box. Picking from a search list or a dropdown
 * that hangs below the popup, or dragging to select text, no longer counts as a click outside.
 */
export function useBackdropClose(ref: React.RefObject<HTMLDialogElement | null>, close: () => void, blocked = false) {
  const downOutside = useRef(false);
  const outside = (d: HTMLDialogElement, x: number, y: number) => {
    const r = d.getBoundingClientRect();
    return x < r.left || x > r.right || y < r.top || y > r.bottom;
  };
  return {
    onPointerDown: (e: React.PointerEvent<HTMLDialogElement>) => {
      const d = ref.current;
      downOutside.current = !!d && e.target === d && outside(d, e.clientX, e.clientY);
    },
    onClick: (e: React.MouseEvent<HTMLDialogElement>) => {
      const d = ref.current;
      const was = downOutside.current;
      downOutside.current = false;
      // A keyboard "click" (Enter on a button) has no position: never a click outside.
      if (!d || blocked || !was || e.target !== d || e.detail === 0 || !outside(d, e.clientX, e.clientY)) return;
      close();
    },
  };
}
