import { PdfButton } from "@/components/PdfButton";
import { RecordHistory } from "@/components/RecordHistory";
import { docHistory } from "@/lib/services/history";
import { requireCtx } from "@/lib/session";
import { getTransfer } from "@/lib/services/stock-ops";
import { can } from "@/lib/access";
import { transferStepAction, transferDecideAction } from "@/app/actions-ops";
import { pendingApproval } from "@/lib/services/workflow";
import { Popup } from "@/components/Popup";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Flash, Link, Money, PageHead, Status, dt, label, ItemLink } from "@/components/ui";
import { D } from "@/lib/money";
import { BulkSet } from "@/components/BulkSet";

export default async function TransferPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { t, lines, events, side } = await getTransfer(ctx, id);
  const cost = lines.some((l) => "unit_cost" in l);
  const canDispatch = side.supplier && can(ctx, "stock", "edit", t.from_branch_id) && t.status === "approved";
  const canReceive = side.requester && can(ctx, "stock", "edit", t.to_branch_id) && t.status === "dispatched";
  const canCancel = (t.status === "requested" && side.requester) || (t.status === "approved" && side.supplier);
  // Client, 4 Dec (Section A #10): who the order waits for, and Approve / Reject here for the approver or the Admin.
  const ap = t.status === "requested" ? await pendingApproval(ctx, "stock_transfer", id) : null;
  const decide = ap && (ap.canAct || ap.asAdmin);
  return (
    <>
      <PageHead title={`Transfer order ${t.doc_no}`} sub={`From ${t.from_code} · ${t.from_name} to ${t.to_code} · ${t.to_name}${t.note ? ` · ${t.note}` : ""}`}><Status s={t.status} /><PdfButton kind="transfer" id={t.id} className="btn ghost sm" /></PageHead>
      <Flash sp={sp} />
      {t.status === "requested" && <div className="flash warn">Waiting for approval{ap ? <> by <b>{ap.waitingFor}</b>{ap.names.length > 0 && ` (${ap.names.join(", ")})`}</> : ""} before {t.from_code} sends the parts. Nothing has moved yet.
        {ap?.own && !ap.asAdmin && " You raised it, so someone else approves it."}</div>}
      {decide && (
        <div className="card row" id="decide" style={{ alignItems: "center" }}>
          <div><b>Approve this transfer order?</b><div className="small muted">Approving sets the parts aside at {t.from_code}; then {t.from_code} dispatches them{ap!.asAdmin ? ". You are approving as the Admin" + (ap!.own ? ", for an order you raised" : "") : ""}.</div></div>
          <form action={transferDecideAction} className="shrink"><input type="hidden" name="id" value={id} /><input type="hidden" name="task_id" value={ap!.taskId} />{ap!.asAdmin && <input type="hidden" name="as" value="admin" />}
            <button className="btn green" name="decision" value="approved">Approve</button></form>
          <div className="shrink"><Popup id="reject-transfer" title={`Reject ${t.doc_no}`} label="Reject" className="btn ghost red-text">
            <form action={transferDecideAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="task_id" value={ap!.taskId} />{ap!.asAdmin && <input type="hidden" name="as" value="admin" />}
              <div className="field"><label htmlFor="reject-why">Reason</label><input id="reject-why" name="comment" required /></div>
              <button className="btn red" name="decision" value="rejected">Reject</button></form>
          </Popup></div>
        </div>
      )}
      {canDispatch && <div className="flash">Approved. {t.from_code} can now dispatch (fulfil) the parts below.</div>}
      {t.reason && <div className="flash warn">{label(t.status)}: {t.reason}</div>}
      <form action={transferStepAction} className="card">
        <input type="hidden" name="id" value={id} />
        {canReceive && lines.length > 1 && <BulkSet kind="fill" prefix="recv[" testId="bulk-transfer-receive" title="Received:" buttons={[{ label: "Everything sent arrived", value: "full" }, { label: "Set all to 0", value: "zero" }]} />}
        <table>
          <thead><tr><th>Part</th><th>For job</th><th className="num">Asked</th><th className="num">Sent</th><th className="num">Received</th>{cost && <th className="num">Unit cost</th>}<th>Short or damaged</th></tr></thead>
          <tbody>{lines.map((l) => (
            <tr key={l.id}><td><ItemLink id={l.item_id} ok={can(ctx, "stock", "view")}>{l.part_no}</ItemLink><div className="small muted">{l.description}</div></td><td>{l.job_id ? <Link href={`/jobs/${l.job_id}`}>{l.job_no}</Link> : "—"}</td>
              <td className="num">{D(l.qty).toString()}</td><td className="num">{D(l.dispatched_qty).toString()}</td>
              <td className="num">{canReceive ? <input name={`recv[${l.id}]`} defaultValue={D(l.dispatched_qty).toString()} data-full={D(l.dispatched_qty).toString()} style={{ width: 80, minWidth: 60 }} /> : D(l.received_qty).toString()}</td>
              {cost && <td className="num">{l.unit_cost ? <Money v={l.unit_cost} /> : "—"}</td>}
              <td className="small">{canReceive ? <input name={`why[${l.id}]`} placeholder="Reason if less arrived" /> : D(l.short_qty).gt(0) ? <><b>{D(l.short_qty).toString()}</b> {l.short_reason}</> : "—"}</td></tr>
          ))}</tbody>
        </table>
        <div className="row" style={{ marginTop: 12 }}>
          {canDispatch && <div className="shrink"><ConfirmButton className="btn" name="step" value="dispatch" message="Dispatch these parts? They leave your stock now.">Dispatch (fulfil)</ConfirmButton></div>}
          {canReceive && <div className="shrink"><button className="btn green" name="step" value="receive">Receive into stock</button></div>}
        </div>
      </form>
      {canCancel && (can(ctx, "stock", "cancel") || can(ctx, "stock", "approve")) && (
        <form action={transferStepAction} className="card row"><input type="hidden" name="id" value={id} /><input type="hidden" name="step" value="cancel" />
          <input name="reason" placeholder="Reason for cancelling" required /><ConfirmButton className="btn ghost red-text shrink" message="Cancel this transfer?">Cancel transfer</ConfirmButton></form>
      )}
      <div className="card"><h2>History</h2>
        <table><tbody>{events.map((e) => <tr key={e.id}><td><Status s={e.status} /></td><td>{e.full_name}</td><td className="small">{e.note}</td><td className="small muted">{dt(e.at)}</td></tr>)}</tbody></table>
      </div>
      <RecordHistory rows={await docHistory(ctx, "transfer", id)} />
    </>
  );
}
