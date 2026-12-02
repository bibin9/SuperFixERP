"use server";
import { requireCtx } from "@/lib/session";
import { AppError } from "@/lib/errors";
import { canQuickAdd, quickSave, quickSpec, type QuickKind, type QuickResult, type QuickSpec } from "@/lib/services/quick-add";

/** The short form for "+ Add new" beside any dropdown, loaded when the button is pressed. */
export async function quickSpecAction(kind: string): Promise<QuickSpec | null> {
  const ctx = await requireCtx();
  if (typeof kind !== "string" || !canQuickAdd(ctx, kind)) return null;
  try { return await quickSpec(ctx, kind); } catch (e) { if (e instanceof AppError) return null; throw e; }
}

/** "+ New" from a picker: saves the record and returns it, so the picker selects it without leaving the page. */
export async function quickAddAction(kind: string, values: Record<string, string>): Promise<QuickResult> {
  const ctx = await requireCtx();
  if (typeof kind !== "string" || !canQuickAdd(ctx, kind)) return { ok: false, err: "This list cannot be added to here." };
  const f = Object.fromEntries(Object.entries(values ?? {}).filter(([k, v]) => typeof k === "string" && typeof v === "string" && !k.startsWith("$")).map(([k, v]) => [k, v.slice(0, 500)]));
  try {
    // No page refresh here: the popup the user is filling stays as it is, and the picker gets the new record.
    return await quickSave(ctx, kind as QuickKind, f);
  } catch (e) {
    if (e instanceof AppError) return { ok: false, err: e.message, field: (e.details as { field?: string } | undefined)?.field };
    if (e instanceof Error && /must be|allows at most|cannot exceed|at least|at most|required|not valid|invalid/i.test(e.message)) return { ok: false, err: e.message };
    throw e;
  }
}
