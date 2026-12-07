import { OlderRows } from "@/components/OlderRows";
import { ServerDates } from "@/components/ServerDates";
import { listDates } from "@/lib/list-dates";
import { offsetOf } from "@/lib/paging";
import { requireCtx } from "@/lib/session";
import { listCustomers } from "@/lib/services/customers";
import { can } from "@/lib/access";
import { Flash, Link, PageHead, custName, dt } from "@/components/ui";

export default async function Customers({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  // Client, 7 Dec: Active (as before), Inactive or All.
  const show = sp.show === "inactive" || sp.show === "all" ? sp.show : "active";
  const rows = await listCustomers(ctx, sp.q ?? "", offsetOf(sp), show, listDates(sp));
  return (
    <>
      <PageHead title="Customers" sub="One customer database shared by every branch.">
        {can(ctx, "customers", "create") && <Link className="btn" href="/customers/new">New customer</Link>}
      </PageHead>
      <Flash sp={sp} />
      <div className="card">
        <form className="row" style={{ marginBottom: 10 }}><div className="field"><label htmlFor="q">Search customers</label><input id="q" name="q" defaultValue={sp.q} placeholder="Name, customer no. or mobile" /></div>{show !== "active" && <input type="hidden" name="show" value={show} />}<button className="btn ghost shrink">Filter</button></form>
        <div className="tabs chips" style={{ marginBottom: 10 }}>{([["active", "Active"], ["inactive", "Inactive"], ["all", "All"]] as const).map(([k, l]) => <Link key={k} className={show === k ? "on" : ""} href={`/customers?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(k !== "active" ? { show: k } : {}) })}`}>{l}</Link>)}</div>
        <table>
          <thead><tr><th>No.</th><th>Name</th><th>Type</th><th>Mobile</th><th className="num">Vehicles</th><th>Status</th><th>Added</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td>{r.customer_no}</td><td><Link href={`/customers/${r.id}`}>{custName(r)}</Link></td><td>{r.customer_type}</td><td>{r.mobile}</td><td className="num">{r.vehicles}</td><td><span className={`pill ${r.active ? "green" : "grey"}`}>{r.active ? "Active" : "Inactive"}</span></td><td className="small">{dt(r.created_at)}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <OlderRows rows={rows} base="/customers" sp={sp} />
      <ServerDates col="Added" />
    </>
  );
}
