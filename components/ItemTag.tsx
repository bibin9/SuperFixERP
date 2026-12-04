import type { ItemTag as Tag } from "@/lib/services/item-tags";

/** "Brand: Bosch · Group: Filters" under a sales or purchase line, on screen and in print (client list, 4 Dec). */
export function ItemTag({ t }: { t?: Tag | null }) {
  if (!t || (!t.brand && !t.group)) return null;
  return <div className="small muted itemtag">{[t.brand && `Brand: ${t.brand}`, t.group && `Group: ${t.group}`].filter(Boolean).join(" · ")}</div>;
}
