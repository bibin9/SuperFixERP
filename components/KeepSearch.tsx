"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Client, 7 Dec ("after searching for an item, if I switch to another tab and come back, the full list shows again"):
 * the last search on this screen is kept for the browser tab. Coming back without a search brings it back; searching
 * with an empty box (or "Show all") clears it.
 */
export function KeepSearch({ name, path, param = "q" }: { name: string; path: string; param?: string }) {
  const router = useRouter();
  useEffect(() => {
    const key = `keep-search:${name}`;
    const url = new URL(window.location.href);
    if (url.searchParams.has(param)) {
      const v = url.searchParams.get(param) ?? "";
      if (v) sessionStorage.setItem(key, v); else sessionStorage.removeItem(key);
      return;
    }
    const kept = sessionStorage.getItem(key);
    if (kept) router.replace(`${path}?${param}=${encodeURIComponent(kept)}`);
  }, [name, path, param, router]);
  return null;
}
