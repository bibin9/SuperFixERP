import { OlderRows } from "@/components/OlderRows";
import { ServerDates } from "@/components/ServerDates";
import { listDates } from "@/lib/list-dates";
import { offsetOf } from "@/lib/paging";
import { requireCtx } from "@/lib/session";
import { listEnquiries, enquiryCounts } from "@/lib/services/enquiries";
import { can, listScope } from "@/lib/access";
import { Flash, Link, Money, PageHead, EnquiryStatus, custName, dt, Plate, CustLink } from "@/components/ui";
import { ListToolbar } from "@/components/ListToolbar";

const TABS: [string, string][] = [["active", "Active"], ["all", "All"], ["open", "Open"], ["booked", "Open, booked"], ["quoted", "Quotation created"], ["approved", "Quotation approved, job card to create"], ["converted", "Job card created"], ["lost", "Cancelled"], ["due", "Follow-up due"]];

export default async function Enquiries({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  // Opens on the enquiries still being worked (UAT, 3 Dec); closed ones stay one tap away under All.
  const chip = sp.status ?? (sp.q ? "all" : "active");
  const status = chip === "all" ? "" : chip;
  const multi = ctx.allBranches || ctx.branchIds.length > 1;
  const custOk = can(ctx, "customers", "view");
  const [rows, counts] = await Promise.all([listEnquiries(listScope(ctx), status, sp.q ?? "", offsetOf(sp), listDates(sp)), enquiryCounts(listScope(ctx))]);
  return (
    <>
      <PageHead title="Enquiries" sub="Every job starts here: enquiry, then quotation, then the customer's approval, then the job card.">
        {can(ctx, "customers", "create") && <Link className="btn" href="/enquiries/new">New enquiry</Link>}
      </PageHead>
      <Flash sp={sp} />
      <ListToolbar base="/enquiries" sp={sp} current={chip} placeholder="Search enquiry no., customer, mobile, plate or service" shown={rows.length} total={counts[status] ?? 0}
        chips={TABS.filter(([s]) => s !== "approved" || (counts[s] ?? 0) > 0 || chip === s).map(([s, label]) => [s, label, counts[s === "all" ? "" : s] ?? 0])} />
      {sp.view === "cards" ? (
        <div className="cardgrid">
          {rows.map((e) => (
            <Link key={e.id} href={e.converted_job_id ? `/jobs/${e.converted_job_id}` : `/enquiries/${e.id}`} className="card lcard" data-date={dt(e.created_at)}>
              <div className="lc-top"><b>{e.doc_no}</b><EnquiryStatus s={e.status} /></div>
              {e.vehicle_id && <div className="lc-car"><Plate v={e} /><span className="muted small">{e.make} {e.model}</span></div>}
              <div className="lc-cust">{e.customer_id ? custName(e) : `${e.contact_name ?? ""} ${e.contact_mobile ?? ""}`}</div>
              <div className="muted small lc-sum">{e.service_asked}</div>
              <div className="lc-foot small"><span>{multi ? e.branch_code : ""}{e.job_no ? ` · ${e.job_no}` : ""}</span><span style={e.overdue ? { color: "var(--late)" } : {}} className={e.overdue ? "" : "muted"}>Follow up {dt(e.follow_up_at)}</span></div>
            </Link>
          ))}
          {!rows.length && <p className="muted">No enquiries.</p>}
        </div>
      ) : (
      <div className="card">
        <table>
          <thead><tr><th>No.</th><th>Date</th>{multi && <th>Branch</th>}<th>Customer</th><th>Vehicle</th><th>Service asked</th><th>Status</th><th>Next</th></tr></thead>
          <tbody>{rows.map((e) => (
            <tr key={e.id}>
              <td><Link href={`/enquiries/${e.id}`}>{e.doc_no}</Link>{e.overdue && <div className="small" style={{ color: "var(--late)" }}>Follow-up due</div>}</td><td className="small">{dt(e.created_at)}</td>{multi && <td>{e.branch_code}</td>}
              <td>{e.customer_id ? <CustLink id={e.customer_id} ok={custOk}>{custName(e)}</CustLink> : `${e.contact_name ?? ""} ${e.contact_mobile ?? ""}`}</td>
              <td className="small">{e.vehicle_id ? <><Plate v={e} /> {e.make} {e.model}</> : <span className="muted">—</span>}</td>
              <td>{e.service_asked}</td>
              <td><EnquiryStatus s={e.status} /></td>
              <td style={{ whiteSpace: "nowrap" }}>
                {e.converted_job_id ? <Link className="btn sm ghost" href={`/jobs/${e.converted_job_id}`}>Open job card {e.job_no}</Link>
                  : e.status === "approved" && e.quote_id ? <Link className="btn sm green" href={`/quotations/${e.quote_id}#create-job`}>Create job card</Link>
                  : e.quote_id ? <Link className="btn sm ghost" href={`/quotations/${e.quote_id}`}>Open quotation</Link>
                  : <Link className="btn sm ghost" href={`/enquiries/${e.id}`}>{["open", "booked"].includes(e.status) ? "Create quotation" : "Open"}</Link>}
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={multi ? 8 : 7} className="muted">No enquiries.</td></tr>}</tbody>
        </table>
      </div>
      )}
      <OlderRows rows={rows} base="/enquiries" sp={sp} />
      <ServerDates col="Date" />
    </>
  );
}
