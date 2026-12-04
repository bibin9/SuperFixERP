import NextLink from "next/link";
import type { StepLink } from "@/lib/next-step";

/**
 * Buttons of the "Next step" box. A link to "#popup-id" is a plain anchor, so the browser fires
 * hashchange and the popup opens; other links go through the router.
 */
export function StepLinks({ links }: { links: StepLink[] }) {
  return (
    <div className="row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
      {links.map((l) => {
        const cls = l.ghost ? "btn ghost" : "btn green";
        if (l.form) return <button key={l.href} form={l.form} className={cls}>{l.text}</button>;
        return l.href.startsWith("#") ? <a key={l.href} className={cls} href={l.href}>{l.text}</a> : <NextLink key={l.href} className={cls} href={l.href}>{l.text}</NextLink>;
      })}
    </div>
  );
}
