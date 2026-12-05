import { getCtx } from "@/lib/session";
import { documentPdf, isPdfKind } from "@/lib/services/pdf-docs";
import { AppError } from "@/lib/errors";

/**
 * Export to PDF (client, 5 Dec): /api/pdf/<kind>/<id> returns the document as an A4 PDF file. Access is the same as
 * the document's own screen; a refusal and a missing document look the same. ?view=1 opens it in the browser instead
 * of downloading it.
 */
export async function GET(req: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const ctx = await getCtx();
  if (!ctx) return new Response("Sign in first", { status: 401 });
  const { kind, id } = await params;
  if (!isPdfKind(kind) || !/^[0-9a-f-]{36}$/.test(id)) return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto") === "https" ? "https" : url.protocol.replace(":", "");
  const origin = `${proto}://${req.headers.get("host") ?? url.host}`;
  try {
    const { bytes, fileName } = await documentPdf(ctx, kind, id, origin);
    return new Response(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${url.searchParams.get("view") === "1" ? "inline" : "attachment"}; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof AppError) return new Response(e.code === "forbidden" ? "Not allowed" : "Not found", { status: e.code === "forbidden" ? 403 : 404 });
    throw e;
  }
}
