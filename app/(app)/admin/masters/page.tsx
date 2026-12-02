import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/session";
import { mastersFor } from "@/lib/services/master-forms";
import { forbidden } from "@/lib/errors";

/** Masters: one screen, every list a tab. Opens on the first list this person may see. */
export default async function Masters() {
  const ctx = await requireCtx();
  const list = mastersFor(ctx);
  if (!list.length) throw forbidden();
  redirect(`/admin/masters/${list[0].key}`);
}
