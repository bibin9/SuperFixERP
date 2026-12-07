"use server";
import { requireCtx } from "@/lib/session";
import { run, withQ } from "@/lib/action-run";
import { invalid } from "@/lib/errors";
import { checkStockUpload, postStockUpload, discardStockUpload } from "@/lib/services/stock-upload";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");

/** The chosen file (Excel .xlsx or CSV, at most 5 MB) as CSV text, or the pasted lines. */
async function uploadText(fd: FormData) {
  const f = fd.get("file");
  if (f && typeof f === "object" && "arrayBuffer" in f && (f as File).size > 0) {
    const file = f as File;
    if (file.size > 5_000_000) throw invalid("The file must be at most 5 MB.");
    if (/\.xlsx$/i.test(file.name)) {
      const { xlsxToCsv } = await import("@/lib/xlsx-read");
      try { return { text: xlsxToCsv(Buffer.from(await file.arrayBuffer())), name: file.name }; }
      catch (e) { throw invalid(e instanceof Error ? e.message : "The Excel file could not be read."); }
    }
    if (/\.xls$/i.test(file.name)) throw invalid("Old Excel .xls files cannot be read. In Excel, Save As Excel Workbook (.xlsx) or CSV and choose it again.");
    return { text: await file.text(), name: file.name };
  }
  return { text: s(fd, "file_text"), name: "" };
}

/** Step 1: check the file and show what each line will do. Nothing is loaded yet. */
export async function checkStockUploadAction(fd: FormData) {
  const ctx = await requireCtx();
  await run("/stock#bulk-upload", async () => {
    const file = await uploadText(fd);
    const r = await checkStockUpload(ctx, { branch_id: s(fd, "branch_id"), kind: s(fd, "kind"), ref: s(fd, "ref"), text: file.text, file_name: file.name });
    // Nothing loadable: the review popup says so itself (an "err" here would reopen the upload popup over it).
    if (!r.summary.ready) return `/stock?upload=${r.id}#stock-upload-checked`;
    return withQ(`/stock?upload=${r.id}#stock-upload-checked`, "ok",
      `File checked: ${r.summary.ready} line(s) ready to post${r.summary.errors ? `, ${r.summary.errors} with a problem` : ""}. Nothing is loaded until you press Post.`);
  });
}

/** Step 2: load the checked lines, once. */
export async function postStockUploadAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = s(fd, "id");
  await run(`/stock?upload=${encodeURIComponent(id)}#stock-upload-checked`, async () => {
    const r = await postStockUpload(ctx, id);
    return withQ(`/stock?upload=${id}#stock-upload-posted`, r.failed && !r.loaded && !r.newParts ? "err" : "ok",
      `Upload posted: ${r.loaded} stock line(s) loaded${r.newParts ? `, ${r.newParts} new part(s) added` : ""}${r.failed ? `, ${r.failed} refused (see below)` : ""}.`);
  });
}

export async function discardStockUploadAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = s(fd, "id");
  await run(`/stock?upload=${encodeURIComponent(id)}#stock-upload-checked`, async () => {
    await discardStockUpload(ctx, id);
    return withQ("/stock", "ok", "Upload discarded. Nothing was loaded.");
  });
}
