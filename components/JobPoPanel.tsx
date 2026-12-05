import { Popup } from "./Popup";
import { Link } from "./ui";
import { raiseJobPoAction } from "@/app/actions-quote";
import { D } from "@/lib/money";
import { poLineText, type JobLinePo, type jobPoForm } from "@/lib/services/job-po";

const PO_COLOR: Record<string, string> = { draft: "amber", pending_approval: "amber", approved: "", partly_received: "violet", received: "green", rejected: "red", cancelled: "grey" };

/** One purchase order of a job line, as a status pill; it opens the order when the user can see orders (client, 5 Dec). */
export function PoPill({ p, link, brief }: { p: JobLinePo; link: boolean; brief?: boolean }) {
  const cls = `pill ${PO_COLOR[p.status] ?? ""}`;
  const text = `PO ${brief ? poLineText(p).split(" · ").slice(0, 2).join(" · ") : poLineText(p)}`;
  return link ? <Link className={cls} href={`/purchasing/${p.poId}`} title={`Open purchase order ${p.docNo} (${p.supplier})`}>{text}</Link>
    : <span className={cls} title={p.supplier}>{text}</span>;
}

/**
 * Client, 5 Dec: "Raise purchase order" on the job card. The order form slides in from the left over the job card:
 * the supplier, then the job's part, consumable and outside-work lines to tick, with quantity and cost.
 * Above it, every order already raised for the job, each opening the order itself.
 */
export function JobPoBar({ jobId, back, form, pos, canSeePo }: {
  jobId: string; back: string; form: Awaited<ReturnType<typeof jobPoForm>>; pos: Record<string, JobLinePo[]>; canSeePo: boolean;
}) {
  const seen = new Map<string, JobLinePo>();
  for (const list of Object.values(pos)) for (const p of list) if (!seen.has(p.poId)) seen.set(p.poId, p);
  const orders = [...seen.values()];
  if (!form && !orders.length) return null;
  const limit = form?.limit ? `AED ${form.limit.toLocaleString("en-US")}` : null;
  const firstSupplier = form?.lines.find((l) => l.supplierId && D(l.open).gt(0))?.supplierId ?? "";
  return (
    <div className="jobpo-bar no-print" id="job-pos">
      {form && (
        <Popup id="raise-po" side title="Raise purchase order for this job" label="+ Raise purchase order" className="btn sm">
          {!form.lines.length ? <p className="small muted">This job has no part, consumable or outside-work line to order. Add the line to the job first.</p> : (
            <form action={raiseJobPoAction}>
              <input type="hidden" name="job_id" value={jobId} /><input type="hidden" name="$back" value={`${back}#job-pos`} />
              <div className="row">
                <div className="field"><label>Supplier <span className="req">*</span></label>
                  <select name="supplier_id" required defaultValue={firstSupplier}><option value="" disabled>Choose the supplier…</option>
                    {form.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name_en}</option>)}</select></div>
                <div className="field"><label>Expected delivery</label><input type="date" name="delivery_date" /></div>
              </div>
              <div className="field"><label>Note to the supplier</label><input name="note" maxLength={300} placeholder="For the job card, if left empty" /></div>
              <h3>Lines to order</h3>
              <div className="tablewrap"><table className="jobpo">
                <thead><tr><th><span className="vh">Order</span></th><th>#</th><th>Part or work</th><th className="num">Job qty</th><th className="num">On order</th><th className="num">Qty to order</th>{form.seeCost && <th className="num">Unit cost AED (excl. VAT)</th>}</tr></thead>
                <tbody>{form.lines.map((l) => {
                  const done = D(l.open).lte(0) || !!l.sourcedBy;
                  // Parts short here are ticked for you: they are what the job is waiting for.
                  const tick = !done && D(l.shortHere).gt(0);
                  return (
                    <tr key={l.id}>
                      <td><input type="checkbox" name={`pick.${l.id}`} defaultChecked={tick} disabled={done} aria-label={`Order line ${l.lineNo}`} /></td>
                      <td>{l.lineNo}</td>
                      <td>{l.partNo ? <b>{l.partNo}</b> : null} {l.description}
                        <div className="small muted">{l.lineType === "outside" ? "outside work" : l.lineType}{l.approval === "pending" ? " · waiting for the customer" : ""}
                          {D(l.shortHere).gt(0) ? ` · ${l.shortHere} short here` : ""}{l.sourcedBy ? ` · coming on transfer ${l.sourcedBy}` : ""}{D(l.open).lte(0) && !l.sourcedBy ? " · fully on order" : ""}</div></td>
                      <td className="num">{l.qty}</td>
                      <td className="num">{l.ordered}</td>
                      <td className="num"><input name={`qty.${l.id}`} defaultValue={done ? "" : l.open} inputMode="decimal" disabled={done} aria-label={`Quantity to order, line ${l.lineNo}`} /></td>
                      {form.seeCost && <td className="num"><input name={`price.${l.id}`} defaultValue={l.unitCost ?? ""} inputMode="decimal" disabled={done} placeholder="0.00" aria-label={`Unit cost, line ${l.lineNo}`} /></td>}
                    </tr>);
                })}</tbody>
              </table></div>
              <p className="small muted">The order is linked to this job: parts are kept for the job when they arrive, outside work is the job&apos;s cost.
                {limit ? ` An order above ${limit} (incl. VAT) goes to head office (Procurement) for approval first.` : ""} A line with no cost stays a draft until the price is put in.</p>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn green shrink" name="save" value="1">Place the order</button>
                <button className="btn ghost shrink" name="save" value="0">Save as draft</button>
              </div>
            </form>
          )}
        </Popup>
      )}
      {orders.length > 0 && <div className="pos small"><span className="muted">Purchase orders for this job:</span>
        {orders.map((p) => <PoPill key={p.poId} p={p} link={canSeePo} brief />)}</div>}
    </div>
  );
}
