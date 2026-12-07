import { OlderRows } from "@/components/OlderRows";
import { ServerDates } from "@/components/ServerDates";
import { listDates } from "@/lib/list-dates";
import { offsetOf } from "@/lib/paging";
import { requireCtx } from "@/lib/session";
import { can, listScope } from "@/lib/access";
import { listQuotations, quotationCounts, QUOTE_TABS } from "@/lib/services/quote-flow";
import { Flash, Link, Money, PageHead, Status, custName, Plate, CustLink, dt } from "@/components/ui";
import { ListToolbar } from "@/components/ListToolbar";

/** Quotations list (UAT walkthrough, 2 Dec): every quotation at each stage, with what to do next. */
export default async function Quotations({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const custOk = can(ctx, "customers", "view");
  const [rows, counts] = await Promise.all([listQuotations(listScope(ctx), sp.status ?? "", sp.q ?? "", offsetOf(sp), listDates(sp)), quotationCounts(listScope(ctx))]);
  return (
    <>
      <PageHead title="Quotations" sub="Each enquiry's quotation, from draft to job card. Ready to send means saved but not yet sent to the customer.">
        {can(ctx, "customers", "create") && can(ctx, "jobs", "edit") && <Link className="btn green" href="/enquiries/new?quote=1">New quotation</Link>}
      </PageHead>
      <Flash sp={sp} />
      <ListToolbar base="/quotations" sp={sp} placeholder="Search quotation no., enquiry no., customer, mobile or plate" shown={rows.length} total={counts[sp.status ?? ""] ?? 0}
        chips={QUOTE_TABS.map(([s, label]) => [s, label, counts[s] ?? 0])} />
      <div className="card">
        <table>
          <thead><tr><th>Quotation no.</th><th>Date</th><th>Branch</th><th>Customer / vehicle</th><th>Enquiry</th><th className="num">Quoted</th><th className="num">Approved</th><th>Status</th><th>Next</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td><Link href={`/quotations/${r.id}`}>{r.doc_no}</Link>{r.revision > 1 && <div className="small muted">revision {r.revision}</div>}</td>
              <td className="small">{dt(r.created_at)}</td>
              <td>{r.branch_code}</td>
              <td><CustLink id={r.customer_id} ok={custOk}>{custName(r)}</CustLink><div className="small">{r.plate_number ? <><Plate v={r} /> {r.make} {r.model}</> : null}</div><div className="small muted">{r.mobile}</div></td>
              <td><Link href={`/enquiries/${r.enquiry_id}`}>{r.enquiry_no}</Link><div className="small muted">{r.service_asked}</div></td>
              <td className="num">{r.line_count ? <Money v={r.grand_total} /> : <span className="muted">—</span>}</td>
              <td className="num">{r.line_count ? <Money v={r.approved_total} /> : <span className="muted">—</span>}</td>
              <td><Status s={r.shown} /></td>
              <td style={{ whiteSpace: "nowrap" }}>{r.converted_job_id
                ? <Link className="btn sm ghost" href={`/jobs/${r.converted_job_id}`}>Open job card {r.job_no}</Link>
                : r.next === "Create job card" ? <Link className="btn sm green" href={`/quotations/${r.id}#create-job`}>Create job card</Link>
                : <Link className="btn sm ghost" href={`/quotations/${r.id}`}>{r.next}</Link>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={9} className="muted">No quotations. Press New quotation, or open an enquiry and press Create quotation.</td></tr>}</tbody>
        </table>
      </div>
      <OlderRows rows={rows} base="/quotations" sp={sp} />
      <ServerDates col="Date" />
    </>
  );
}
