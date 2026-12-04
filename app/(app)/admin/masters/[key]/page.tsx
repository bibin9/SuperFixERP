import { requireCtx } from "@/lib/session";
import { MasterScreen } from "@/components/MasterScreen";

export default async function MasterPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { key } = await params;
  const sp = await searchParams;
  return <MasterScreen ctx={ctx} mkey={key} sp={sp} back={`/admin/masters/${key}`} />;
}
