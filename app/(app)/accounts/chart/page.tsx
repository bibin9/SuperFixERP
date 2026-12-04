import { requireCtx } from "@/lib/session";
import { MasterScreen } from "@/components/MasterScreen";

/** Client, 4 Dec: the Chart of accounts in the Accounting section, the same list and forms as Settings, Masters. */
export default async function ChartOfAccounts({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  return <MasterScreen ctx={ctx} mkey="accounts" sp={sp} back="/accounts/chart" title="Chart of accounts" tabs={false}
    sub="Ledger accounts with Tally-style groups. Leave the code empty to get the next free number for the account's type." />;
}
