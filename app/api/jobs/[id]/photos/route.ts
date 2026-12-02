import { getCtx } from "@/lib/session";
import { addCheckinPhoto } from "@/lib/services/jobs";
import { AppError } from "@/lib/errors";

/**
 * Adds one check-in photo in the background (UAT, 2 Dec): the job card page does not reload, so whatever was
 * typed in the check-in stays on the screen. Same rules as before (at most 12, 5 MB each, job not closed).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // Only from our own pages: the browser's Origin must be this site.
  const origin = req.headers.get("origin"), host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host || new URL(origin).host !== host) return Response.json({ error: "Not allowed" }, { status: 403 });
  const ctx = await getCtx();
  if (!ctx) return Response.json({ error: "Sign in again, then add the photo." }, { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return Response.json({ error: "Job card not found" }, { status: 404 });
  const fd = await req.formData();
  const f = fd.get("photo");
  if (!(f instanceof File) || !f.size) return Response.json({ error: "Take or choose the photo." }, { status: 400 });
  if (f.size > 5 * 1024 * 1024) return Response.json({ error: `${f.name} is larger than 5 MB.` }, { status: 400 });
  try {
    const attId = await addCheckinPhoto(ctx, id, String(fd.get("label") || ""), { name: f.name, type: f.type, bytes: Buffer.from(await f.arrayBuffer()) });
    return Response.json({ id: attId, label: String(fd.get("label") || "Other"), mime: f.type });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
