"use client";
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * After a save or a move to the next step the page goes back to the top, where the message and the next step are
 * (UAT, 2 Dec). The server marks a finished save with ?done=…; it is taken off the address again here.
 */
export function ScrollTopAfterSave() {
  const path = usePathname();
  const sp = useSearchParams();
  const done = sp.get("done");
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => {
      window.scrollTo({ top: 0 });
      const u = new URL(window.location.href);
      u.searchParams.delete("done");
      window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
    }, 0);
    return () => clearTimeout(t);
  }, [path, done]);
  return null;
}
