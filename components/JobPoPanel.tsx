import { Popup } from "./Popup";
import { Link, ItemLink } from "./ui";
import { raiseJobPoAction, requestPartFromBranchAction, receiveJobTransferAction } from "@/app/actions-quote";
import { issueAction } from "@/app/actions";
import { poSaveOrderAction, poStepAction } from "@/app/actions-ops";
import { D } from "@/lib/money";
import { poLineText, partNextStep, needsOrder, type JobLinePo, type jobPoForm, type jobPartsFlow, type JobPartRow } from "@/lib/services/job-po";
import { BulkSet } from "./BulkSet";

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
export function JobPoBar({ jobId, back, form, pos, canSeePo, parts, itemLinks }: {
  jobId: string; back: string; form: Awaited<ReturnType<typeof jobPoForm>>; pos: Record<string, JobLinePo[]>; canSeePo: boolean;
  /** Client, 7 Dec: part numbers link to the item profile (users who can see stock). */
  itemLinks?: boolean;
  /** Client, 5 Dec: the parts panel (order, receive, issue in one place); left out where it is not wanted. */
  parts?: Awaited<ReturnType<typeof jobPartsFlow>> | null;
}) {
  const seen = new Map<string, JobLinePo>();
  for (const list of Object.values(pos)) for (const p of list) if (!seen.has(p.poId)) seen.set(p.poId, p);
  const orders = [...seen.values()];
  if (!form && !orders.length && !parts?.rows.length) return null;
  // Client, 5 Dec ("still Raise purchase order button there, why?"): shown only while something is left to order.
  const leftToOrder = !!form?.lines.some(needsOrder);
  const limit = form?.limit ? `AED ${form.limit.toLocaleString("en-US")}` : null;
  const firstSupplier = form?.lines.find((l) => l.supplierId && D(l.open).gt(0))?.supplierId ?? "";
  return (
    <div className="jobpo-bar no-print" id="job-pos">
      {parts && parts.rows.length > 0 && <JobPartsPanel jobId={jobId} back={back} f={parts} canSeePo={canSeePo} canRaise={leftToOrder} itemLinks={itemLinks} />}
      {form && leftToOrder && (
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
              <BulkSet kind="check" prefix="pick." testId="bulk-po-lines" title="Lines:" buttons={[{ label: "Select all", value: "on" }, { label: "Clear", value: "off" }]} />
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
                      <td>{l.partNo ? <b><ItemLink id={l.itemId} ok={!!itemLinks}>{l.partNo}</ItemLink></b> : null} <ItemLink id={l.itemId} ok={!!itemLinks}>{l.description}</ItemLink>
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

const TONE: Record<string, string> = { green: "green", amber: "amber", blue: "", grey: "grey" };

/** The three steps of one line: ordered, received, issued, each ticked when done. */
function Steps({ r, canSeePo }: { r: JobPartRow; canSeePo?: boolean }) {
  const live = r.pos.filter((p) => !["cancelled", "rejected"].includes(p.status));
  const ordered = live.reduce((a, p) => a.plus(["draft", "pending_approval"].includes(p.status) ? 0 : p.qty), D(0));
  const received = live.reduce((a, p) => a.plus(p.received), D(0));
  const fromStock = r.stock && !live.length && D(r.short).lte(0);
  const cell = (done: boolean, text: React.ReactNode) => <td className="small">{done ? <b style={{ color: "var(--green)" }}>✓ </b> : null}{text}</td>;
  return <>
    {cell(fromStock || ordered.gt(0), fromStock ? "From stock" : live.length ? live.map((p, k) => <span key={p.poId + k}>{k ? ", " : ""}{/* Client, 7 Dec: the PO number opens the PO. */}
      {canSeePo ? <Link className="plink" href={`/purchasing/${p.poId}`}>{p.docNo}</Link> : p.docNo}{p.status === "draft" ? " (draft)" : p.status === "pending_approval" ? " (approval)" : ""}</span>)
      : r.transfer ? <>Transfer {canSeePo ? <Link className="plink" href={`/stock/transfers/${r.transfer.id}`}>{r.transfer.docNo}</Link> : r.transfer.docNo}</> : "Not ordered")}
    {cell(fromStock || (live.length > 0 && received.gte(ordered) && ordered.gt(0)), fromStock ? "In the store" : live.length ? `${received.toString()} of ${ordered.toString()}` : "—")}
    {r.stock || r.lineType === "outside"
      ? cell(r.stock && D(r.issued).gte(r.qty), r.stock ? `${r.issued} of ${r.qty}` : "Not a stock part")
      : cell(D(r.issued).gte(r.qty), `${r.issued} of ${r.qty} (on the job when received)`)}
  </>;
}

/**
 * Client, 5 Dec: "make it very simple". Every part of the job in one panel that slides in from the left: for each
 * line, 1. ordered, 2. received, 3. issued to the job, and the one button for what comes next, all on the job card.
 */
export function JobPartsPanel({ jobId, back, f, canSeePo, canRaise, itemLinks }: {
  jobId: string; back: string; f: Awaited<ReturnType<typeof jobPartsFlow>>; canSeePo: boolean; canRaise: boolean; itemLinks?: boolean;
}) {
  const here = `${back}#job-parts`;
  const steps = f.rows.map((r) => ({ r, s: partNextStep(r) }));
  const todo = steps.filter((x) => ["place", "receive", "issue", "transfer_receive"].includes(x.s.action) || (x.s.action === "order" && (x.r.stock || x.r.lineType !== "outside"))).length;
  return (
    <Popup id="job-parts" side title="Parts for this job: order, receive, issue" label={todo ? `Parts: ${todo} to do` : "Parts: all done"} className={todo ? "btn green sm" : "btn ghost sm"}>
      <p className="small muted" style={{ marginTop: 0 }}>Every part follows three steps, all done here: <b>1. Order</b> it (only if it is not in stock) → <b>2. Receive</b> it when the supplier delivers → <b>3. Issue</b> it to this job. The button on each line is the next step.</p>
      {canRaise && f.canOrder && f.open && <p><a className="btn sm" href="#raise-po">+ Raise purchase order</a></p>}
      <div className="tablewrap"><table className="jobpo">
        <thead><tr><th>#</th><th>Part or work</th><th>1. Ordered</th><th>2. Received</th><th>3. Issued</th><th>Next step</th></tr></thead>
        <tbody>{steps.map(({ r, s }) => (
          <tr key={r.id}>
            <td>{r.lineNo}</td>
            <td>{r.partNo ? <b><ItemLink id={r.itemId} ok={!!itemLinks}>{r.partNo}</ItemLink> </b> : null}<ItemLink id={r.itemId} ok={!!itemLinks}>{r.description}</ItemLink><div className="small muted">{r.lineType === "outside" ? "outside work" : r.lineType} · qty {r.qty}</div></td>
            <Steps r={r} canSeePo={canSeePo} />
            <td style={{ minWidth: 230 }}>
              <span className={`pill ${TONE[s.tone]}`} style={{ whiteSpace: "normal" }}>{s.text}</span>
              {s.po && canSeePo && <div className="small"><Link href={`/purchasing/${s.po.poId}`}>Open {s.po.docNo}</Link></div>}
              {f.open && s.action === "order" && f.canOrder && canRaise && <div style={{ marginTop: 6 }}><a className="btn sm" href="#raise-po">Order it</a>{r.stock && D(r.short).gt(0) && !(r.elsewhere.length && f.canTransfer) ? <> <a className="small" href={`#source-${r.id}`}>or ask another branch</a></> : null}</div>}
              {f.open && s.action === "order" && r.stock && !f.canOrder && !f.canTransfer && <div className="small muted">The branch user or Procurement orders it.</div>}
              {s.action === "transfer" && r.transfer && <div className="small"><Link href={`/stock/transfers/${r.transfer.id}`}>Open {r.transfer.docNo}</Link></div>}
              {s.action === "transfer_receive" && r.transfer && <div className="small"><Link href={`/stock/transfers/${r.transfer.id}`}>Open {r.transfer.docNo}</Link></div>}
              {f.open && s.action === "transfer_receive" && r.transfer && (f.canIssue ? (
                <form action={receiveJobTransferAction} style={{ marginTop: 6 }}><input type="hidden" name="transfer_id" value={r.transfer.id} /><input type="hidden" name="$back" value={here} />
                  <button className="btn green sm">Part arrived: receive it</button>
                  <div className="small muted">Receives everything sent on {r.transfer.docNo}. A short delivery is received on the transfer itself.</div></form>
              ) : <div className="small muted">The store at this branch receives it when it arrives.</div>)}
              {f.open && s.action === "order" && r.stock && D(r.short).gt(0) && r.elsewhere.length > 0 && f.canTransfer && (
                <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap" }}>{r.elsewhere.slice(0, 3).map((e) => (
                  <form key={e.branchId} action={requestPartFromBranchAction}><input type="hidden" name="line_id" value={r.id} /><input type="hidden" name="from_branch_id" value={e.branchId} /><input type="hidden" name="$back" value={here} />
                    <button className="btn ghost sm">Transfer from {e.code} ({e.free})</button></form>))}</div>
              )}
              {r.typedReceipts.length > 0 && D(r.issued).lt(r.qty) && <p className="flash warn small" style={{ margin: "6px 0 0" }}>
                {r.typedReceipts.join(", ")} was received as a typed line, not as this part, so no stock came in and there is nothing to issue. Receive the part into stock under Stock, Opening stock or a receipt without a purchase order (it is kept for this job), then issue it here.</p>}
              {f.open && s.action === "place" && s.po && f.canOrder && (f.seeCost ? (() => {
                // Client, 5 Dec: one order can hold several of the job's lines; the order is placed once, with a price for every line.
                const same = steps.flatMap((x) => x.r.pos.filter((q) => q.poId === s.po!.poId).map((q) => ({ r: x.r, q })));
                if (same[0]?.r.id !== r.id) return <div className="small muted">Placed together with line {same[0]?.r.lineNo} ({s.po.docNo}): put in the prices there.</div>;
                return <form action={poSaveOrderAction} style={{ marginTop: 6 }}>
                  <input type="hidden" name="po_id" value={s.po.poId} /><input type="hidden" name="$back" value={here} />
                  {same.map(({ r: x, q }) => <div key={q.poLineId} className="row" style={{ alignItems: "flex-end" }}>
                    {same.length > 1 && <div className="small shrink" style={{ minWidth: 90 }}>Line {x.lineNo}{x.partNo ? ` · ${x.partNo}` : ""}</div>}
                    <div className="field"><label>Qty</label><input name={`ln.${q.poLineId}.qty`} defaultValue={q.qty} inputMode="decimal" /></div>
                    <div className="field"><label>Unit cost AED</label><input name={`ln.${q.poLineId}.unit_price`} defaultValue={q.unitPrice && D(q.unitPrice).gt(0) ? q.unitPrice : ""} inputMode="decimal" required /></div>
                  </div>)}
                  <button className="btn green shrink">Place the order</button></form>;
              })() : <div className="small muted">Procurement puts in the price and places it.</div>)}
              {s.action === "receive" && s.po && f.canReceive && (
                <form action={poStepAction} className="row" style={{ marginTop: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="po_id" value={s.po.poId} /><input type="hidden" name="$back" value={here} /><input type="hidden" name="request_key" value={crypto.randomUUID()} />
                  <div className="field"><label>Received qty</label><input name={`qty[${s.po.poLineId}]`} defaultValue={s.po.toReceive} inputMode="decimal" /></div>
                  <div className="field"><label>Delivery note</label><input name="delivery_note" /></div>
                  <button className="btn green shrink" name="step" value="receive">Receive</button></form>
              )}
              {s.action === "receive" && !f.canReceive && <p className="flash warn small" style={{ margin: "6px 0 0" }}>You cannot receive goods at this branch. The store keeper receives it here when it arrives.</p>}
              {r.stock && r.approval === "approved" && ["issue", "receive"].includes(s.action) && f.canIssue && (s.action === "issue" || D(r.pos.reduce((a, p) => a.plus(["cancelled", "rejected"].includes(p.status) ? 0 : p.received), D(0))).gt(r.issued)) && (
                <form action={issueAction} className="row" style={{ marginTop: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="job_id" value={jobId} /><input type="hidden" name="line_id" value={r.id} /><input type="hidden" name="$back" value={here} /><input type="hidden" name="request_key" value={crypto.randomUUID()} />
                  <div className="field"><label>Issue qty</label><input name="qty" defaultValue={D(r.qty).minus(r.issued).toString()} inputMode="decimal" /></div>
                  <button className="btn green shrink">Issue to the job</button></form>
              )}
              {s.action === "issue" && !f.canIssue && <p className="flash warn small" style={{ margin: "6px 0 0" }}>You cannot issue parts at this branch (it needs the store permission). Ask the store keeper or the branch manager to issue it; they see the same button here.</p>}
            </td>
          </tr>))}</tbody>
      </table></div>
      {steps.some((x) => x.r.stock && x.r.approval === "approved") && steps.filter((x) => x.r.stock && x.r.approval === "approved").every((x) => x.s.text.startsWith("Done"))
        && <p className="flash ok small">All parts are issued to the job. Close this panel and follow the next step on the job card (assign the technicians, then start the work).</p>}
      <p className="small muted">A part received for this job is kept for it; nobody else can take it. Technicians are assigned once the parts are issued.</p>
    </Popup>
  );
}
