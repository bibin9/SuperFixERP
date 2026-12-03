import { requireCtx } from "@/lib/session";
import { listSettings } from "@/lib/services/admin";
import { settingAction } from "@/app/actions";
import { Flash, PageHead, label } from "@/components/ui";

export default async function Settings({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const rows = (await listSettings(ctx)).filter((r) => r.grp !== "Style");
  const groups = [...new Set(rows.map((r) => r.grp))];
  return (
    <>
      <PageHead title="Settings" sub="Limits, rules and switches for the whole business. Each change is recorded with the old and new value." />
      <Flash sp={sp} />
      <p className="muted">Colours, logo, text size and night mode are on <a href="/admin/style">Look and night mode</a>.</p>
      {groups.map((g) => (
        <div className="card" key={g}><h2>{g}</h2>
          <table><tbody>{rows.filter((r) => r.grp === g).map((r) => (
            <tr key={r.id}><td style={{ width: "45%" }} title={r.key}><b>{r.description || label(r.key.split(".").pop())}</b>{r.branch_code && ` (${r.branch_code})`}</td>
              <td><form action={settingAction} className="row"><input type="hidden" name="id" value={r.id} /><input name="value" aria-label={r.description || r.key} defaultValue={typeof r.value === "string" ? r.value : JSON.stringify(r.value)} /><button className="btn ghost sm shrink">Save</button></form></td></tr>
          ))}</tbody></table>
        </div>
      ))}
    </>
  );
}
