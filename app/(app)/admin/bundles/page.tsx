import { requireCtx } from "@/lib/session";
import { listBundles } from "@/lib/services/bundles";
import { masters } from "@/lib/services/masters";
import { saveBundleAction, bundleActiveAction } from "@/app/actions";
import { BundleLines } from "@/components/BundleLines";
import { canAnywhere } from "@/lib/access";
import { forbidden } from "@/lib/errors";
import { Flash, Link, Money, PageHead } from "@/components/ui";
import { MasterTabs, masterTabs } from "@/components/MasterTabs";
import { D } from "@/lib/money";

export default async function Bundles({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canAnywhere(ctx, "settings", "view")) throw forbidden();
  const sp = await searchParams;
  const edit = canAnywhere(ctx, "settings", "edit");
  const [bundles, m] = await Promise.all([listBundles(ctx, { all: true }), masters(ctx)]);
  const cur = sp.id ? bundles.find((b) => b.id === sp.id) : null;
  const showForm = edit && (cur || sp.new);
  return (
    <>
      <PageHead title="Masters" sub="Service bundles: a whole service, every labour line and part, added to a quotation in one tap. Prices come from the service and part masters.">
        {edit && !showForm && <Link className="btn" href="/admin/bundles?new=1">+ Create bundle</Link>}
      </PageHead>
      <MasterTabs list={masterTabs(ctx)} at="bundles" />
      <Flash sp={sp} />
      {showForm && (
        <form action={saveBundleAction} className="card">
          <h2>{cur ? `Edit ${cur.name_en}` : "Create a bundle"}</h2>
          {cur && <><input type="hidden" name="id" value={cur.id} /><input type="hidden" name="version" value={cur.version} /></>}
          <div className="grid2">
            <div className="field"><label>Code</label><input name="code" required defaultValue={cur?.code} placeholder="e.g. B-10K-TOY" /></div>
            <div className="field"><label>Name</label><input name="name_en" required defaultValue={cur?.name_en} placeholder="10,000 km service, Toyota" /></div>
            <div className="field"><label>Name in Arabic</label><input name="name_ar" dir="rtl" defaultValue={cur?.name_ar ?? ""} /></div>
            <div className="field"><label>For vehicles (make, model or size)</label><input name="for_vehicles" defaultValue={cur?.for_vehicles ?? ""} placeholder="Toyota Land Cruiser" /></div>
            <div className="field"><label>Status</label><select name="active" defaultValue={cur && !cur.active ? "0" : "1"}><option value="1">Active</option><option value="0">Not used any more</option></select></div>
          </div>
          <h3>Lines</h3>
          <BundleLines services={m.services} items={m.items} initial={(cur?.lines ?? []).map((l) => ({ kind: l.service_id ? "labour" : "part", ref: l.service_id ?? l.item_id, qty: D(l.qty).toString(), price: l.unit_price ? String(l.unit_price) : "" }))} />
          <div className="row" style={{ marginTop: 12 }}><button className="btn">Save bundle</button><Link className="btn ghost" href="/admin/bundles">Cancel</Link></div>
        </form>
      )}
      <div className="card">
        <table>
          <thead><tr><th>Bundle</th><th>For vehicles</th><th>Labour</th><th>Parts</th><th className="num">Price today</th><th>Status</th><th><span className="vh">Actions</span></th></tr></thead>
          <tbody>{bundles.map((b) => (
            <tr key={b.id}><td><b>{b.name_en}</b><div className="small muted">{b.code}</div></td><td>{b.for_vehicles ?? "—"}</td>
              <td className="small">{b.lines.filter((l) => l.service_id).map((l) => <div key={l.id}>{l.service_name}{D(l.qty).gt(1) ? ` × ${D(l.qty).toString()}` : ""}</div>)}</td>
              <td className="small">{b.lines.filter((l) => l.item_id).map((l) => <div key={l.id}>{D(l.qty).toString()} × {l.part_no}{l.unit_price ? <span className="muted"> @ {String(l.unit_price)}</span> : null}</div>)}</td>
              <td className="num"><Money v={b.price} /></td><td>{b.active ? <span className="pill green">Active</span> : <span className="pill">Not used</span>}</td>
              <td style={{ whiteSpace: "nowrap" }}>{edit && <><Link className="btn ghost sm" href={`/admin/bundles?id=${b.id}`}>Edit</Link>{" "}
                <form action={bundleActiveAction} style={{ display: "inline" }}><input type="hidden" name="id" value={b.id} /><input type="hidden" name="active" value={b.active ? "0" : "1"} />
                  <button className="btn ghost sm">{b.active ? "Switch off" : "Switch on"}</button></form></>}</td></tr>
          ))}
          {!bundles.length && <tr><td colSpan={7} className="muted">No bundles yet. Press + Create bundle.</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}
