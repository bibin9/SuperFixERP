import { OlderRows } from "@/components/OlderRows";
import { ServerDates } from "@/components/ServerDates";
import { listDates } from "@/lib/list-dates";
import { QuickAdd } from "@/components/QuickAdd";
import { quickSpec } from "@/lib/services/quick-add";
import { offsetOf } from "@/lib/paging";
import { today } from "@/lib/services/stock";
import { requireCtx } from "@/lib/session";
import { listPos } from "@/lib/services/purchasing";
import { masters } from "@/lib/services/masters";
import { can, listScope, suppOk } from "@/lib/access";
import { createPoWithLinesAction } from "@/app/actions-ops";
import { PoLineRows } from "@/components/PoLineRows";
import { canSee } from "@/lib/access";
import { PO_STAGE_LABEL, PAY_STATUS_LABEL } from "@/lib/services/purchasing";
import { Flash, Link, Money, PageHead, Status, d, label, SuppLink } from "@/components/ui";
import { PurchTabs } from "@/components/PurchTabs";
import { D } from "@/lib/money";

const STATES = ["", "draft", "pending_approval", "approved", "partly_received", "received", "rejected", "cancelled"];
// Client, 4 Dec: the stages of an order after it is saved, as filters of their own.
const STAGES = ["pending_receipt", "pending_billing", "billed"];

export default async function Pos({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [rows, m] = await Promise.all([listPos(listScope(ctx), sp.status ?? "", offsetOf(sp), sp.supplier ?? "", listDates(sp)), masters(ctx)]);
  const qs = await quickSpec(ctx, "suppliers");
  const here = ctx.currentBranchId;
  const locs = m.branches.filter((x: { id: string }) => x.id === here || can(ctx, "purchasing", "create", x.id));
  // UAT, 3 Dec: with no orders at all, lead with what the screen is for and the next step; filters and headers come with records.
  const none = !rows.length && !sp.status && !sp.page && !sp.supplier && !sp.from && !sp.to;
  return (
    <>
      <PageHead title="Purchase orders" sub="Pick the supplier, add the lines and press Save order: the order is ready to send and to receive.">
        {/* Client, 4 Dec: a "+ New purchase order" button at the top, as on Transfer orders. */}
        {here && can(ctx, "purchasing", "create", here) && <Link className="btn green" href="/purchasing?new=1#new-po">+ New purchase order</Link>}
      </PageHead>
      <PurchTabs at="/purchasing" />
      <Flash sp={sp} />
      {none && <div className="card empty-state"><b>No purchase orders yet.</b><p className="muted small">A purchase order asks a supplier for parts. Start one below, or from Low stock, where each part has a Replenish button.</p><Link className="btn ghost sm" href="/stock/reorder">Open Low stock</Link></div>}
      {/* Client, 4 Dec: the new order is made like a transfer order: supplier and all the parts on one form, one card.
          "Create and add lines" still makes a draft and opens it (with any lines typed here), as before. */}
      {here && can(ctx, "purchasing", "create", here) && (
        <details className="card" id="new-po" open={none || !!sp.new}><summary><b>New purchase order</b></summary>
          <form action={createPoWithLinesAction} style={{ marginTop: 12 }}>
            <div className="row">
              <div className="field" style={{ gridColumn: "span 2" }}><label>Supplier</label><div className="picker"><select name="supplier_id" required defaultValue=""><option value="" disabled>Choose a supplier</option>{m.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name_en}</option>)}</select>{qs && <QuickAdd spec={qs} target="supplier_id" label="+ New supplier" />}</div></div>
              {/* Client, 7 Dec: the location was hidden (it was the branch picked at the top). */}
              <div className="field"><label>Location (receive at)</label>{locs.length > 1
                ? <select name="branch_id" defaultValue={here} data-add="off">{locs.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name_en}</option>)}</select>
                : <><input type="hidden" name="branch_id" value={here} /><div style={{ padding: "8px 0" }}>{locs[0] ? `${locs[0].code} · ${locs[0].name_en}` : ""}</div></>}</div>
              <div className="field"><label>Order date</label><input type="date" name="doc_date" defaultValue={today()} max={today()} title="An earlier date for an order placed before today" /></div>
              <div className="field"><label>Delivery date</label><input type="date" name="delivery_date" /></div>
              <div className="field"><label>Terms</label><input name="terms" placeholder="e.g. 30 days" /></div>
              <div className="field"><label>Note</label><input name="note" placeholder="Why it is needed" /></div>
            </div>
            <PoLineRows items={m.items} taxCodes={m.taxCodes} cost={canSee(ctx, "purchase_cost", here)} />
            <div className="row" style={{ marginTop: 10 }}>
              <div className="shrink"><button className="btn green" name="save_as" value="save">Save order</button></div>
              <div className="shrink"><button className="btn ghost" name="save_as" value="draft">Create and add lines</button></div>
            </div>
            <p className="small muted">Save order: the order is ready to send to the supplier (or goes for approval, when orders need approval); then receive it into stock, or keep it as pending receipt. Create and add lines: a draft that opens on its own page to finish later.</p>
          </form>
        </details>
      )}
      {!none && <>
      {/* Client, 4 Dec: a supplier found in the search opens its purchase orders. */}
      {sp.supplier && <div className="flash">Purchase orders of <b>{m.suppliers.find((x) => x.id === sp.supplier)?.name_en ?? rows[0]?.supplier_name ?? "this supplier"}</b>. <Link href="/purchasing">Show all suppliers</Link></div>}
      <div className="tabs">{STATES.map((s) => <Link key={s} className={(sp.status ?? "") === s ? "on" : ""} href={`/purchasing${s ? `?status=${s}` : ""}`}>{s ? label(s) : "All"}</Link>)}
        {STAGES.map((s) => <Link key={s} className={sp.status === s ? "on" : ""} href={`/purchasing?status=${s}`}>{PO_STAGE_LABEL[s]}</Link>)}</div>
      <div className="card">
        <table>
          <thead><tr><th>Order</th><th>Date</th><th>Branch</th><th>Supplier</th><th>Status</th><th>Payment</th><th className="num">Received</th><th className="num">Total incl. VAT</th><th>Delivery</th><th><span className="vh">Actions</span></th></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}><td><Link href={`/purchasing/${p.id}`}>{p.doc_no}</Link></td><td className="small">{p.doc_date ? d(String(p.doc_date).slice(0, 10)) : ""}</td><td>{p.branch_code}</td><td><SuppLink id={p.supplier_id} ok={suppOk(ctx)}>{p.supplier_name}</SuppLink></td>
              <td>{/* Client, 4 Dec: Pending receipt, Pending billing and Billed in place of approved and received. */}<Status s={p.stage ?? p.status} text={PO_STAGE_LABEL[p.stage]} /></td>
              <td>{p.pay_status ? <Status s={p.pay_status} text={PAY_STATUS_LABEL[p.pay_status]} /> : Number(p.advance_paid ?? 0) > 0 ? <span className="pill violet">Advance paid</span> : <span className="muted small">—</span>}</td>
              <td className="num">{D(p.received).toString()} of {D(p.ordered).toString()}</td><td className="num">{"grand_total" in p ? <Money v={p.grand_total} /> : <span className="muted">hidden</span>}</td>
              <td className="small">{p.delivery_date ? d(new Date(p.delivery_date).toISOString().slice(0, 10)) : "—"}</td>
              <td>{["approved", "partly_received"].includes(p.status) && (can(ctx, "stock", "create", p.branch_id) || can(ctx, "purchasing", "edit", p.branch_id)) && <Link className="btn sm green" href={`/purchasing/${p.id}#receive`}>Receive into stock</Link>}</td></tr>
          ))}{!rows.length && <tr><td colSpan={10} className="muted">No purchase orders.</td></tr>}</tbody>
        </table>
      </div>
      <OlderRows rows={rows} base="/purchasing" sp={sp} />
      <ServerDates col="Date" />
      </>}
    </>
  );
}
