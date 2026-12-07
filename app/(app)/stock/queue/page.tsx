import { PR_STAGE } from "@/lib/services/workshop";
import { requireCtx } from "@/lib/session";
import { storeQueue } from "@/lib/services/stock-ops";
import { can } from "@/lib/access";
import { issueAction, issueAllAction } from "@/app/actions";
import { BulkSet } from "@/components/BulkSet";
import { partRequestCloseAction, partRequestDecideAction } from "@/app/actions-ops";
import { PartRequestOutcome } from "@/components/PartRequestOutcome";
import { Flash, Link, PageHead, Status, dt, ItemLink } from "@/components/ui";
import { StockTabs } from "@/components/StockTabs";
import { D } from "@/lib/money";

export default async function Queue({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const { requests, toIssue, leftOnClosed, followUps } = await storeQueue(ctx);
  const canIssue = can(ctx, "stock", "edit", ctx.currentBranchId);
  const canDecide = canIssue || can(ctx, "jobs", "edit", ctx.currentBranchId);
  return (
    <>
      <PageHead title="Store queue" sub="Parts to hand out at this branch. Stock leaves the store only against a job line." />
      <StockTabs at="/stock/queue" />
      <Flash sp={sp} />
      {!requests.length && !toIssue.length && !leftOnClosed.length && !followUps.length && <div className="card empty-state"><b>No parts waiting to be handed out.</b><p className="muted small">Technicians' part requests and approved parts on job cards appear here. When one arrives, issue it against the job line.</p></div>}
      {requests.length > 0 && <div className="card"><h2>Requests from technicians</h2>
        <table>
          <thead><tr><th>Job</th><th>Part</th><th className="num">Qty</th><th>Asked by</th><th>Status</th><th>Note</th><th><span className="vh">Actions</span></th></tr></thead>
          <tbody>{requests.map((r) => (
            <tr key={r.id}><td><Link href={`/jobs/${r.job_card_id}`}>{r.job_no}</Link></td><td><ItemLink id={r.item_id} ok={can(ctx, "stock", "view")}>{r.part_no ?? ""}</ItemLink><div className="small muted">{r.item_desc}</div></td>
              <td className="num">{D(r.qty).toString()}</td><td className="small">{r.requested_name}<div className="muted">{dt(r.requested_at)}</div></td>
              <td>{(() => { const st = PR_STAGE[r.stage] ?? PR_STAGE.to_quote; return <span className={`pill ${st.tone}`}>{st.store}</span>; })()}</td><td className="small">{r.note}</td>
              <td>{canIssue && r.stage === "to_issue" && <form action={partRequestCloseAction} className="row"><input type="hidden" name="id" value={r.id} /><input type="hidden" name="$back" value="/stock/queue" />
                <button name="status" value="issued" className="btn ghost sm shrink">Mark handed out</button></form>}
                {canIssue && r.stage === "declined" && <form action={partRequestDecideAction}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="$back" value="/stock/queue" />
                  <button name="outcome" value="not_needed" className="btn ghost sm shrink">Close: not required</button></form>}
                {["to_quote", "quoted"].includes(r.stage) && <span className="small muted">With the service advisor</span>}</td></tr>
          ))}</tbody>
        </table>
      </div>}
      {leftOnClosed.length > 0 && <div className="card"><h2>Left open on jobs already handed over</h2>
        <p className="small muted">The car has left, so there is nothing to issue. Nothing is billed or taken from stock here: choose what happens to each request. Its history stays on the job card.</p>
        <table>
          <thead><tr><th>Job</th><th>Part</th><th className="num">Qty</th><th>Asked by</th><th>Outcome</th></tr></thead>
          <tbody>{leftOnClosed.map((r) => (
            <tr key={r.id}><td><Link href={`/jobs/${r.job_card_id}`}>{r.job_no}</Link> <Status s={r.job_status} /></td><td><ItemLink id={r.item_id} ok={can(ctx, "stock", "view")}>{r.part_no ?? ""}</ItemLink><div className="small muted">{r.item_desc}</div></td>
              <td className="num">{D(r.qty).toString()}</td><td className="small">{r.requested_name}<div className="muted">{dt(r.requested_at)}</div></td>
              <td>{canDecide ? <PartRequestOutcome id={r.id} status={r.status} back="/stock/queue" /> : <span className="small muted">The service advisor decides it.</span>}</td></tr>
          ))}</tbody>
        </table>
      </div>}
      {followUps.length > 0 && <div className="card"><h2>Follow up separately</h2>
        <p className="small muted">Kept for a later visit. Nothing to issue now. The owner quotes it to the customer, then marks it done.</p>
        <table>
          <thead><tr><th>Job</th><th>Part</th><th className="num">Qty</th><th>Owner</th><th>Next</th></tr></thead>
          <tbody>{followUps.map((r) => (
            <tr key={r.id}><td><Link href={`/jobs/${r.job_card_id}`}>{r.job_no}</Link> <Status s={r.job_status} /></td><td><ItemLink id={r.item_id} ok={can(ctx, "stock", "view")}>{r.part_no ?? ""}</ItemLink><div className="small muted">{r.item_desc}</div></td>
              <td className="num">{D(r.qty).toString()}</td><td className="small">{r.follow_up_name}<div className="muted">since {dt(r.follow_up_at)}</div>{r.outcome_note && <div className="muted">{r.outcome_note}</div>}</td>
              <td>{canDecide ? <PartRequestOutcome id={r.id} status={r.status} back="/stock/queue" /> : <span className="small muted">Quote it to the customer on their next visit</span>}</td></tr>
          ))}</tbody>
        </table>
      </div>}
      {toIssue.length > 0 && <div className="card"><h2>Approved parts not yet issued</h2>
        {/* Client, 5 Dec: tick several lines, from any job, and issue each one's open quantity in one press. */}
        {canIssue && toIssue.length > 1 && <form action={issueAllAction} id="bulk-issue" data-testid="bulk-issue-form" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <input type="hidden" name="request_key" value={crypto.randomUUID()} /><input type="hidden" name="$back" value="/stock/queue" />
          <BulkSet kind="check" prefix="qty." testId="bulk-queue" title="Select:" buttons={[{ label: "All", value: "on" }, { label: "None", value: "off" }]} />
          <button className="btn green sm shrink">Issue selected (open qty)</button>
        </form>}
        <table>
          <thead><tr>{canIssue && toIssue.length > 1 && <th><span className="vh">Select</span></th>}<th>Job</th><th>Part</th><th className="num">Issued</th><th className="num">Committed</th><th>Issue</th></tr></thead>
          <tbody>{toIssue.map((r) => (
            <tr key={r.job_line_id}>{canIssue && toIssue.length > 1 && <td><input type="checkbox" form="bulk-issue" name={`qty.${r.job_line_id}`} value={D(r.qty).minus(r.issued_qty).toString()} aria-label={`Select ${r.job_no} ${r.part_no}`} /></td>}<td><Link href={`/jobs/${r.job_id}`}>{r.job_no}</Link> <Status s={r.job_status} /></td><td><ItemLink id={r.item_id} ok={can(ctx, "stock", "view")}>{r.part_no}</ItemLink><div className="small muted">{r.description}</div></td>
              <td className="num">{D(r.issued_qty).toString()} of {D(r.qty).toString()}</td>
              <td className="num">{r.committed ? D(r.committed).toString() : "0"}{D(r.back_ordered ?? 0).gt(0) && <div><span className="pill amber">back-ordered {D(r.back_ordered).toString()}</span></div>}</td>
              <td>{canIssue && <form action={issueAction} className="row"><input type="hidden" name="job_id" value={r.job_id} /><input type="hidden" name="line_id" value={r.job_line_id} /><input type="hidden" name="request_key" value={crypto.randomUUID()} /><input type="hidden" name="$back" value="/stock/queue" />
                <input name="qty" defaultValue={D(r.qty).minus(r.issued_qty).toString()} style={{ width: 80, minWidth: 60 }} /><button className="btn sm shrink">Issue</button></form>}</td></tr>
          ))}</tbody>
        </table>
      </div>}
    </>
  );
}
