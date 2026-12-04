import { getCtx } from "@/lib/session";
import { globalSearch } from "@/lib/services/search";

/** Results for the search box at the top while typing (UAT, 3 Dec): the same search as the Search page. */
export async function GET(req: Request) {
  const ctx = await getCtx();
  if (!ctx) return Response.json({ rows: [] }, { status: 401 });
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const rows = await globalSearch(ctx, q.slice(0, 80));
  return Response.json({ rows }, { headers: { "Cache-Control": "private, no-store" } });
}
