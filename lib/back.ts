// The Back button's way up: the nearest real screen above a path.
import { APP_ROUTES } from "./app-routes";
// A screen pattern such as /jobs/[id]/invoice, as a test for a real path.
const PATTERNS = APP_ROUTES.map((r) => new RegExp("^" + r.replace(/\[[^\]]+\]/g, "[^/]+") + "$"));
const isScreen = (p: string) => PATTERNS.some((re) => re.test(p));

/** The nearest screen above this one: /jobs/123/invoice gives /jobs/123, /stock/items/9 gives /stock. */
export function upFrom(path: string): string {
  const parts = path.split("/").filter(Boolean);
  for (let n = parts.length - 1; n > 0; n--) {
    const p = "/" + parts.slice(0, n).join("/");
    if (isScreen(p)) return p;
  }
  return "/";
}

