"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { upFrom } from "@/lib/back";

/**
 * Client, 4 Dec: every screen below a menu screen (a job card, a new enquiry, an item profile, a
 * payslip ...) gets the same Back button at the top left. It goes back to where the person came from;
 * opened from a link or a new tab, it goes up to the screen above (the job card list for a job card).
 * Menu screens and Home have the menu instead, so they show none.
 */
export function BackBar({ menu }: { menu: string[] }) {
  const path = usePathname();
  const router = useRouter();
  const top = new Set(["/", ...menu]);
  if (top.has(path)) return null;
  const up = upFrom(path);
  const back = (e: React.MouseEvent) => {
    let sameSite = false;
    try { sameSite = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch { /* no referrer */ }
    if (sameSite && history.length > 1) { e.preventDefault(); router.back(); }
  };
  return (
    <div className="backbar no-print">
      <Link href={up} onClick={back} className="backbtn" aria-label="Back to the previous screen">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 18l-6-6 6-6" /></svg>
        <span>Back</span>
      </Link>
    </div>
  );
}
