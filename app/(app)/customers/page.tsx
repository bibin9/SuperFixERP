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
  const rows = await listCustomers(ctx, sp.q ?? "", offsetOf(sp), listDates(sp));
  return (
    <>
      <PageHead title="Customers" sub="One customer database shared by every branch.">
        {can(ctx, "customers", "create") && <Link className="btn" href="/customers/new">New customer</Link>}
      </PageHead>
      <Flash sp={sp} />
      <div className="card">
        <form className="row" style={{ marginBottom: 10 }}><div className="field"><label htmlFor="q">Search customers</label><input id="q" name="q" defaultValue={sp.q} placeholder="Name, customer no. or mobile" /></div><button className="btn ghost shrink">Filter</button></form>
        <table>
          <thead><tr><th>No.</th><th>Name</th><th>Type</th><th>Mobile</th><th className="num">Vehicles</th><th>Added</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td>{r.customer_no}</td><td><Link href={`/customers/${r.id}`}>{custName(r)}</Link></td><td>{r.customer_type}</td><td>{r.mobile}</td><td className="num">{r.vehicles}</td><td className="small">{dt(r.created_at)}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <OlderRows rows={rows} base="/customers" sp={sp} />
      <ServerDates col="Added" />
    </>
  );
}
