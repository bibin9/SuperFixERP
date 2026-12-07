import { NextRequest, NextResponse } from "next/server";
import { getCtx } from "@/lib/session";
import { canAnywhere } from "@/lib/access";
import { csvRow } from "@/lib/csv";
import { toXlsx } from "@/lib/xlsx";
import { UPLOAD_COLUMNS, templateRows } from "@/lib/services/stock-upload";

/** Bulk stock upload template (Stock by branch, Bulk upload): Excel or CSV, blank with examples or with every inventory part listed. */
export async function GET(req: NextRequest) {
  const ctx = await getCtx();
  if (!ctx) return new NextResponse("Sign in first.", { status: 401 });
  if (!canAnywhere(ctx, "stock", "create")) return new NextResponse("You cannot load stock.", { status: 403 });
  const withParts = req.nextUrl.searchParams.get("parts") === "1";
  const csv = req.nextUrl.searchParams.get("format") === "csv";
  const header = UPLOAD_COLUMNS.map((c) => c.label);
  const rows = await templateRows(ctx, withParts);
  const name = `stock-upload-${withParts ? "my-parts" : "template"}.${csv ? "csv" : "xlsx"}`;
  const body = csv ? Buffer.from("﻿" + [csvRow(header), ...rows.map((r) => csvRow(r))].join("\r\n") + "\r\n", "utf8") : toXlsx("Stock upload", header, rows);
  return new NextResponse(new Uint8Array(body), { headers: {
    "Content-Type": csv ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
}
