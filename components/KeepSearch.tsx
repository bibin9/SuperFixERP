"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Client, 7 Dec ("after searching for an item, if I switch to another tab and come back, the full list shows again"):
 * the last search on this screen is kept on this computer, across the app's tabs and browser tabs. Coming back without a search brings it back; searching
 * with an empty box (or "Show all") clears it.
 */
export function KeepSearch({ name, path, param = "q" }: { name: string; path: string; param?: string }) {
  const router = useRouter();
  useEffect(() => {
    const key = `keep-search:${name}`;
    const url = new URL(window.location.href);
    if (url.searchParams.has(param)) {
      const v = url.searchParams.get(param) ?? "";
      if (v) localStorage.setItem(key, v); else localStorage.removeItem(key);
      return;
    }
    const kept = localStorage.getItem(key);
    // Anything else in the address (an open upload check, a saved message, a #popup) is kept with the search.
    if (kept) { url.searchParams.set(param, kept); router.replace(`${path}?${url.searchParams.toString()}${url.hash}`); }
  }, [name, path, param, router]);
  return null;
}
