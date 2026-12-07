import { requireCtx } from "@/lib/session";
import { itemProfile, relatedTransactions, sortRows, RELATED_SORTS } from "@/lib/services/profile-history";
import { Flash, Link, Money, PageHead, Status, d, dt, label, SuppLink, PartyNote } from "@/components/ui";
import { can, suppOk } from "@/lib/access";
import { getMaster } from "@/lib/services/master-forms";
import { masterActiveAction } from "@/app/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { MasterForm } from "@/components/MasterScreen";
import { Popup } from "@/components/Popup";
import { StockTabs } from "@/components/StockTabs";
import { D } from "@/lib/money";

/** Item profile (client list, 4 Dec): the part's details, stock at each branch, and every inward and outward transaction. */
export default async function ItemProfile({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { item: i, stock, onOrder, inTransit, moves, docs, cost } = await itemProfile(ctx, id);
  const dir = sp.dir === "in" || sp.dir === "out" ? sp.dir : "";
  const shown = moves.filter((m) => !dir || (dir === "in" ? D(m.qty_in).gt(0) : D(m.qty_out).gt(0)));
  const base = `/stock/items/${id}`;
  // Client, 7 Dec: one Related transactions list (stock movements and documents) with a Filter and sortable columns.
  const related = relatedTransactions({ moves, docs }, label);
  const dOk = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const rf = { type: sp.rt ?? "", branch: sp.rb ?? "", from: dOk(sp.rfrom), to: dOk(sp.rto) };
  const group = (k: string) => (k.startsWith("Inward") ? "Inward (stock in)" : k.startsWith("Outward") ? "Outward (stock out)" : k);
  const types = [...new Set(related.map((r) => group(r.kind)))].sort();
  const branches = [...new Set(related.map((r) => r.branch))].sort();
  const rShown = sortRows(related.filter((r) => (!rf.type || group(r.kind) === rf.type) && (!rf.branch || r.branch === rf.branch) && (!rf.from || r.date >= rf.from) && (!rf.to || r.date <= rf.to)),
    sp.rsort, sp.rdir, RELATED_SORTS, ["qty_in", "qty_out", "amount"]);
  const rq = (extra: Record<string, string>) => {
    const q = new URLSearchParams(Object.entries({ rt: rf.type, rb: rf.branch, rfrom: rf.from, rto: rf.to, rsort: sp.rsort ?? "", rdir: sp.rdir ?? "", ...extra }).filter(([, v]) => v));
    return `${base}${q.size ? `?${q}` : ""}#related`;
  };
  const rth = (k: string, text: string, num = false) => {
    const on = sp.rsort === k; const next = on && sp.rdir === "asc" ? "desc" : on ? "asc" : ["date", "amount", "qty_in", "qty_out"].includes(k) ? "desc" : "asc";
    return <th className={num ? "num" : ""} aria-sort={on ? (sp.rdir === "asc" ? "ascending" : "descending") : undefined}>
      <Link className="sorthead" href={rq({ rsort: k, rdir: next })} title={`Sort by ${text.toLowerCase()}`}>{text}{on ? (sp.rdir === "asc" ? " ▲" : " ▼") : " ↕"}</Link></th>;
  };
  const rFiltering = !!(rf.type || rf.branch || rf.from || rf.to);
  // Client, 7 Dec: the item can be edited right here, in a popup with the item master's own form (same permission: Masters, edit).
  const editMaster = can(ctx, "settings", "edit") ? await getMaster(ctx, "items") : null;
  const editRow = editMaster?.rows.find((r) => r.id === id) ?? null;
  return (
    <>
      <PageHead title={`${i.part_no} · ${i.description}`} sub={<>{[i.brand && `Brand: ${i.brand}`, i.group_name && `Group: ${i.group_name}`, i.oem_part_no && `OEM ${i.oem_part_no}`, i.uom].filter(Boolean).join(" · ")}{" · "}{/* Client, 7 Dec: Active / Inactive. */}<span className={`pill ${i.active ? "green" : "grey"}`} data-testid="item-status">{i.active ? "Active" : "Inactive"}</span></>}>
        {editMaster && editRow && <Popup id="edit-item" wide title={`Edit item ${i.part_no}`} label="Edit item" className="btn"><MasterForm def={editMaster.def} options={editMaster.options} mkey="items" back={base} r={editRow} /></Popup>}
        {editMaster && editRow && (
          // Client, 7 Dec: an inactive item keeps its stock and history but is no longer offered on new documents.
          <form action={masterActiveAction} className="inline"><input type="hidden" name="$master" value="items" /><input type="hidden" name="$key" value={JSON.stringify([id])} /><input type="hidden" name="$back" value={base} />
            <input type="hidden" name="active" value={i.active ? "false" : "true"} /><ConfirmButton className="btn ghost" message={i.active ? "Make this item inactive? Its stock and history stay; it is no longer offered on new documents." : "Make this item active again?"}>{i.active ? "Make inactive" : "Make active"}</ConfirmButton></form>)}
        <Link className="btn ghost" href={`/stock?q=${encodeURIComponent(i.part_no)}`}>Stock by branch</Link>
      </PageHead>
      <StockTabs at="/stock" />
      <Flash sp={sp} />
      <div className="card"><h2>Stock at each branch</h2>
        {stock.length ? <table><thead><tr><th>Branch</th><th className="num">On hand</th><th className="num" title="Everything booked: approved job cards and approved transfer orders to other branches">Committed</th><th className="num">Free</th><th className="num" title="Ordered from suppliers on saved purchase orders, not received yet">On order</th><th className="num" title="Needed for approved quotations (job cards) and confirmed sales orders, but not in stock at this branch">Back ordered</th><th className="num" title="Dispatched to this branch on a transfer order from another branch, not received yet">In transit</th><th></th></tr></thead>
          <tbody>{stock.map((s) => <tr key={s.branch_id}><td>{s.code} · {s.name_en}</td><td className="num">{D(s.on_hand).toString()}</td><td className="num">{D(s.committed).plus(s.reserved).toString()}{D(s.reserved).gt(0) && <div className="small muted">jobs {D(s.committed).toString()} · transfers {D(s.reserved).toString()}</div>}</td><td className="num"><b>{D(s.free).toString()}</b></td><td className="num">{D(s.on_order).gt(0) ? <b>{D(s.on_order).toString()}</b> : "0"}</td><td className="num">{D(s.back_ordered ?? 0).gt(0) ? <b style={{ color: "var(--warn, #b45309)" }}>{D(s.back_ordered).toString()}</b> : "0"}</td>
            <td className="num">{D(s.in_transit ?? 0).gt(0) ? <a href="#in-transit"><b>{D(s.in_transit).toString()}</b></a> : "0"}</td>
            <td>{ctx.branchIds.includes(s.branch_id) && <Link className="small" href={`/stock/ledger?item=${id}&branch=${s.branch_id}`}>Stock ledger</Link>}</td></tr>)}</tbody></table>
          : <p className="small muted">Not stocked at any branch yet.</p>}
      </div>
      {/* Client, 4 Dec: the open purchase orders behind the On order quantity. */}
      <div className="card" id="on-order"><h2>On order from suppliers</h2>
        {onOrder.length ? <table><thead><tr><th>Purchase order</th><th>Branch</th><th>Supplier</th><th>Delivery</th><th className="num">Still to come</th></tr></thead>
          <tbody>{onOrder.map((o) => <tr key={o.id}><td><Link href={`/purchasing/${o.id}`}>{o.doc_no}</Link></td><td>{o.branch}</td><td><SuppLink id={o.supplier_id} ok={suppOk(ctx)}>{o.supplier}</SuppLink></td>
            <td className="small">{o.delivery_date ? d(new Date(o.delivery_date).toISOString().slice(0, 10)) : "—"}</td><td className="num">{D(o.qty).toString()}</td></tr>)}</tbody></table>
          : <p className="small muted">Nothing on order.</p>}
      </div>
      {/* Client, 7 Dec: stock on its way between branches shows here once dispatched, until the other branch receives it. */}
      <div className="card" id="in-transit"><h2>In transit between branches</h2>
        {inTransit.length ? <table><thead><tr><th>Transfer order</th><th>From</th><th>To</th><th>Dispatched</th><th>Status</th><th className="num">In transit</th></tr></thead>
          <tbody>{inTransit.map((t) => <tr key={t.id}><td><Link href={`/stock/transfers/${t.id}`}>{t.doc_no}</Link></td><td>{t.from_code}</td><td>{t.to_code}</td>
            <td className="small">{t.dispatched_at ? dt(t.dispatched_at) : "—"}</td>
            <td>{t.status === "dispatched" ? <Status s="dispatched" /> : <span className="pill red" title={t.short_reason ?? undefined}>short on receipt{t.short_reason ? `: ${t.short_reason}` : ""}</span>}</td>
            <td className="num"><b>{D(t.qty).toString()}</b></td></tr>)}</tbody></table>
          : <p className="small muted">Nothing in transit.</p>}
      </div>
      <div className="card" id="related"><h2>Related transactions</h2>
        <details className="filterbox" open={rFiltering}><summary className="btn ghost sm">Filter{rFiltering ? " (on)" : ""}</summary>
          <form className="row" action={`${base}#related`}>
            <div className="field"><label>Type</label><select name="rt" defaultValue={rf.type} data-add="off"><option value="">All types</option>{types.map((t) => <option key={t} value={t}>{t}</option>)}</select></div>
            <div className="field"><label>Branch</label><select name="rb" defaultValue={rf.branch} data-add="off"><option value="">All branches</option>{branches.map((b) => <option key={b} value={b}>{b}</option>)}</select></div>
            <div className="field"><label>From</label><input type="date" name="rfrom" defaultValue={rf.from} /></div>
            <div className="field"><label>To</label><input type="date" name="rto" defaultValue={rf.to} /></div>
            {sp.rsort && <input type="hidden" name="rsort" value={sp.rsort} />}{sp.rdir && <input type="hidden" name="rdir" value={sp.rdir} />}
            <div className="shrink"><button className="btn sm">Apply</button></div>
          </form></details>
        {rFiltering && <p className="small">{[rf.type, rf.branch, rf.from && `from ${d(rf.from)}`, rf.to && `to ${d(rf.to)}`].filter(Boolean).join(" · ")} · <Link href={`${base}#related`}>Clear filter</Link></p>}
        {rShown.length ? <div className="tablewrap"><table>
          <thead><tr>{rth("kind", "Type")}{rth("doc_no", "Number")}{rth("date", "Date")}{rth("branch", "Branch")}{rth("status", "Status")}{rth("qty_in", "In", true)}{rth("qty_out", "Out", true)}{rth("amount", "Amount (AED)", true)}{rth("note", "Details")}{rth("by", "By")}</tr></thead>
          <tbody>{rShown.map((r, k) => <tr key={r.kind + r.doc_no + k}><td>{r.kind}</td><td>{r.href ? <Link href={r.href}>{r.doc_no}</Link> : r.doc_no}</td><td className="small">{d(r.date)}</td><td>{r.branch}</td>
            <td>{r.status ? <Status s={r.status} /> : ""}</td><td className="num">{r.qty_in ? D(r.qty_in).toString() : ""}</td><td className="num">{r.qty_out ? D(r.qty_out).toString() : ""}</td>
            <td className="num">{r.amount != null ? <Money v={r.amount} /> : ""}</td><td className="small muted"><PartyNote note={r.note} party={r.party} /></td><td className="small">{r.by ?? ""}</td></tr>)}</tbody>
        </table></div> : <p className="small muted">{rFiltering ? "Nothing matches the filter." : "No transactions with this item yet."}</p>}
      </div>
      {/* Client, 7 Dec: the same transactions by section, kept below and folded (the Related transactions list above replaces them). */}
      <details className="card" open={!!dir}><summary><b>The same transactions by section</b> <span className="small muted">(inward and outward; orders, quotations and invoices)</span></summary>
      <div className="card" id="moves"><h2>Inward and outward transactions</h2>
        <div className="tabs">
          <Link className={!dir ? "on" : ""} href={`${base}#moves`}>All ({moves.length})</Link>
          <Link className={dir === "in" ? "on" : ""} href={`${base}?dir=in#moves`}>Inward ({moves.filter((m) => D(m.qty_in).gt(0)).length})</Link>
          <Link className={dir === "out" ? "on" : ""} href={`${base}?dir=out#moves`}>Outward ({moves.filter((m) => D(m.qty_out).gt(0)).length})</Link>
        </div>
        {shown.length ? <div className="tablewrap"><table>
          <thead><tr><th>When</th><th>Branch</th><th>Transaction</th><th>Document</th><th className="num">In</th><th className="num">Out</th><th className="num">Balance</th>{cost && <th className="num">Rate</th>}<th>By</th></tr></thead>
          <tbody>{shown.map((m) => <tr key={m.id}><td className="small">{dt(m.at)}</td><td>{m.branch}</td><td>{label(m.move_type)}</td>
            <td>{m.href ? <Link href={m.href}>{m.job_no ?? m.doc_ref}</Link> : m.doc_ref}</td>
            <td className="num">{D(m.qty_in).gt(0) ? D(m.qty_in).toString() : ""}</td><td className="num">{D(m.qty_out).gt(0) ? D(m.qty_out).toString() : ""}</td><td className="num">{D(m.balance_qty).toString()}</td>
            {cost && <td className="num">{m.unit_cost != null ? <Money v={m.unit_cost} /> : ""}</td>}<td className="small">{m.full_name}</td></tr>)}</tbody>
        </table></div> : <p className="small muted">No stock movements at your branches.</p>}
      </div>
      <div className="card"><h2>Orders, quotations and invoices with this item</h2>
        {docs.length ? <div className="tablewrap"><table>
          <thead><tr><th>Type</th><th>Number</th><th>Date</th><th>Branch</th><th>Status</th><th className="num">Amount (AED, before VAT)</th><th>Details</th></tr></thead>
          <tbody>{docs.map((x, k) => <tr key={x.kind + x.doc_no + k}><td>{x.kind}</td><td><Link href={x.href}>{x.doc_no}</Link></td><td className="small">{d(x.date)}</td><td>{x.branch}</td>
            <td>{x.status ? <Status s={x.status} /> : ""}</td><td className="num">{x.amount != null ? <Money v={x.amount} /> : ""}</td><td className="small muted"><PartyNote note={x.note} party={x.party} /></td></tr>)}</tbody>
        </table></div> : <p className="small muted">No documents list this item yet.</p>}
      </div>
      </details>
    </>
  );
}
