import Link from "next/link";
import { can } from "@/lib/access";
import { mastersFor } from "@/lib/services/master-forms";
import type { Ctx } from "@/lib/access";

/**
 * One Masters screen (UAT, 2 Dec): every master list is a tab. The first row picks the area (Workshop, Stock,
 * Accounts…), the second the list in that area. Service bundles sit with the workshop lists.
 */
export type MasterTab = { key: string; title: string; group: string; href?: string };

export function MasterTabs({ list, at }: { list: MasterTab[]; at: string }) {
  const groups = [...new Set(list.map((m) => m.group))];
  const cur = list.find((m) => m.key === at)?.group ?? groups[0];
  const hrefOf = (m: MasterTab) => m.href ?? `/admin/masters/${m.key}`;
  return (
    <div className="no-print">
      <div className="tabs">{groups.map((g) => {
        const first = list.find((m) => m.group === g)!;
        return <Link key={g} className={g === cur ? "on" : ""} href={hrefOf(first)}>{g}</Link>;
      })}</div>
      <div className="tabs subtabs">{list.filter((m) => m.group === cur).map((m) => <Link key={m.key} className={m.key === at ? "on" : ""} href={hrefOf(m)}>{m.title}</Link>)}</div>
    </div>
  );
}

/** Every master list this person may see, plus service bundles with the workshop lists. */
export function masterTabs(ctx: Ctx): MasterTab[] {
  const list: MasterTab[] = mastersFor(ctx).map((m) => ({ key: m.key, title: m.title, group: m.group }));
  if (can(ctx, "settings", "view")) {
    const at = list.findIndex((m) => m.group === "Workshop");
    const b = { key: "bundles", title: "Service bundles", group: "Workshop", href: "/admin/bundles" };
    if (at >= 0) list.splice(list.filter((m) => m.group === "Workshop").length + at, 0, b); else list.push(b);
  }
  return list;
}
