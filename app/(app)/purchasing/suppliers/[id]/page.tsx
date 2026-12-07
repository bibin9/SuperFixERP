import { requireCtx } from "@/lib/session";
import { canAnywhere, can } from "@/lib/access";
import { getMaster } from "@/lib/services/master-forms";
import { MasterForm } from "@/components/MasterScreen";
import { masterActiveAction } from "@/app/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { supplierProfile, sortHistory, sortRows, ITEM_SORTS } from "@/lib/services/profile-history";
import { Flash, Link, LinkedText, Money, PageHead, Status, d } from "@/components/ui";
import { textLinks } from "@/lib/services/text-links";
import { PurchTabs } from "@/components/PurchTabs";
import { D } from "@/lib/money";

/**
 * Vendor profile (client, 7 Dec): the same as the customer profile for a supplier: Finance with the balance (Cr when we
 * owe them), transactions (orders, receipts, bills, payments and advances) with a Filter and sortable columns, and the
 * items purchased from them with quantities and purchase values.
 */
export default async function VendorProfile({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { supplier: s, tx, items, finance: fin, cost } = await supplierProfile(ctx, id);
  const base = `/purchasing/suppliers/${id}`;
  const kinds = [...new Set(tx.map((t) => t.kind))];
  const dOk = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const from = dOk(sp.from), to = dOk(sp.to);
  const filtered = tx.filter((t) => (!sp.tx || t.kind === sp.tx) && (!from || t.date >= from) && (!to || t.date <= to));
  const shown = sortHistory(filtered, sp.sort, sp.dir);
  const tl = await textLinks(ctx, shown.map((t) => t.note));
  const q = (extra: Record<string, string>, hash: string) => {
    const u = new URLSearchParams(Object.entries({ tx: sp.tx ?? "", from, to, sort: sp.sort ?? "", dir: sp.dir ?? "", isort: sp.isort ?? "", idir: sp.idir ?? "", ...extra }).filter(([, v]) => v));
    return `${base}${u.size ? `?${u}` : ""}#${hash}`;
  };
  const th = (k: string, text: string, num = false, sk = "sort", dk = "dir", hash = "transactions") => {
    const on = sp[sk] === k; const next = on && sp[dk] === "asc" ? "desc" : on ? "asc" : ["date", "amount", "qty", "value", "last_price", "last_date", "receipts"].includes(k) ? "desc" : "asc";
    return <th className={num ? "num" : ""} aria-sort={on ? (sp[dk] === "asc" ? "ascending" : "descending") : undefined}>
      <Link className="sorthead" href={q({ [sk]: k, [dk]: next }, hash)} title={`Sort by ${text.toLowerCase()}`}>{text}{on ? (sp[dk] === "asc" ? " ▲" : " ▼") : " ↕"}</Link></th>;
  };
  const filtering = !!(sp.tx || from || to);
  const itemRows = sortRows(items, sp.isort, sp.idir, ITEM_SORTS, ["qty", "value", "receipts", "last_price"]);
  // Client, 7 Dec: laid out like the customer profile: Active / Inactive, Edit details on this page, Make inactive.
  const editMaster = can(ctx, "settings", "edit") ? await getMaster(ctx, "suppliers") : null;
  const editRow = editMaster?.rows.find((r) => r.id === id) ?? null;
  return (
    <>
      <PageHead title={s.name_en} sub={<>{[s.code, s.trn && `TRN ${s.trn}`, s.phone, s.country, s.payment_terms_days ? `${s.payment_terms_days} days` : null].filter(Boolean).join(" · ")}{" · "}<span className={`pill ${s.active ? "green" : "grey"}`} data-testid="supplier-status">{s.active ? "Active" : "Inactive"}</span></>}>
        {canAnywhere(ctx, "purchasing", "view") && <Link className="btn ghost" href={`/purchasing?supplier=${id}`}>Purchase orders</Link>}
        {canAnywhere(ctx, "accounting", "view") && <Link className="btn ghost" href={`/accounts/statement?party=supplier&id=${id}`}>Statement</Link>}
        {canAnywhere(ctx, "accounting", "create") && <Link className="btn ghost" href={`/accounts/payables/pay?supplier=${id}`}>Pay supplier</Link>}
        {editRow ? <Link className="btn ghost" href="#details">Edit details</Link>
          : canAnywhere(ctx, "settings", "view") && <Link className="btn ghost" href={`/admin/masters/suppliers?edit=${encodeURIComponent(JSON.stringify([id]))}`}>Edit details</Link>}
        {editRow && (
          <form action={masterActiveAction} className="inline"><input type="hidden" name="$master" value="suppliers" /><input type="hidden" name="$key" value={JSON.stringify([id])} /><input type="hidden" name="$back" value={base} />
            <input type="hidden" name="active" value={s.active ? "false" : "true"} /><ConfirmButton className="btn ghost" message={s.active ? "Make this supplier inactive? Their history stays; they are no longer offered on new purchase orders." : "Make this supplier active again?"}>{s.active ? "Make inactive" : "Make active"}</ConfirmButton></form>)}
      </PageHead>
      <PurchTabs at="/purchasing/suppliers" />
      <Flash sp={sp} />
      {fin && (
        <div className="card" id="finance"><h2>Finance</h2>
          <div className="row kpis">
            <div className="kpi"><div className="small muted">Balance</div><b className="num">{fin.side ? <><Money v={fin.balance.toFixed(2)} /> {fin.side}</> : "Nil"}</b>
              <div className="small muted">{fin.side === "Cr" ? "We owe the supplier" : fin.side === "Dr" ? "The supplier owes us (advances, returns)" : "Nothing owed either way"}</div></div>
            <div className="kpi"><div className="small muted">Open bills ({fin.openCount})</div><b className="num"><Money v={fin.openBills.toFixed(2)} /></b>
              {fin.overdue.gt(0) && <div className="small late-text">Overdue <Money v={fin.overdue.toFixed(2)} /></div>}</div>
            <div className="kpi"><div className="small muted">Advances not used yet (Dr)</div><b className="num"><Money v={fin.advances.toFixed(2)} /></b></div>
            <div className="kpi"><div className="small muted">On order, not received</div><b className="num"><Money v={fin.onOrder.toFixed(2)} /></b><div className="small muted">Saved purchase orders (VAT included)</div></div>
            <div className="kpi"><div className="small muted">Received, not billed</div><b className="num"><Money v={fin.unbilled.toFixed(2)} /></b><div className="small muted">At order price, before VAT</div></div>
            <div className="kpi"><div className="small muted">Credit limit</div><b className="num">{Number(fin.creditLimit) > 0 ? <Money v={fin.creditLimit} /> : "—"}</b><div className="small muted">{fin.terms ? `${fin.terms} days` : "Cash"}</div></div>
          </div>
        </div>)}
      <div className="card" id="transactions"><h2>Transactions</h2>
        <details className="filterbox" open={filtering}><summary className="btn ghost sm">Filter{filtering ? " (on)" : ""}</summary>
          <form className="row" action={`${base}#transactions`}>
            <div className="field"><label>Type</label><select name="tx" defaultValue={sp.tx ?? ""} data-add="off"><option value="">All types</option>{kinds.map((k) => <option key={k} value={k}>{k}</option>)}</select></div>
            <div className="field"><label>From</label><input type="date" name="from" defaultValue={from} /></div>
            <div className="field"><label>To</label><input type="date" name="to" defaultValue={to} /></div>
            {sp.sort && <input type="hidden" name="sort" value={sp.sort} />}{sp.dir && <input type="hidden" name="dir" value={sp.dir} />}
            <div className="shrink"><button className="btn sm">Apply</button></div>
          </form></details>
        {filtering && <p className="small">{[sp.tx, from && `from ${d(from)}`, to && `to ${d(to)}`].filter(Boolean).join(" · ")} · <Link href={`${base}#transactions`}>Clear filter</Link></p>}
        {shown.length ? <div className="tablewrap"><table>
          <thead><tr>{th("kind", "Type")}{th("doc_no", "Number")}{th("date", "Date")}{th("branch", "Branch")}{th("status", "Status")}{cost && th("amount", "Amount (AED)", true)}{th("note", "Details")}</tr></thead>
          <tbody>{shown.map((t, k) => <tr key={t.kind + t.doc_no + k}><td>{t.kind}</td><td><Link href={t.href}>{t.doc_no}</Link></td><td className="small">{d(t.date)}</td><td>{t.branch}</td>
            <td>{t.status ? <Status s={t.status} /> : ""}</td>{cost && <td className="num">{t.amount != null ? <Money v={t.amount} /> : ""}</td>}<td className="small muted"><LinkedText text={t.note ?? ""} links={tl} /></td></tr>)}</tbody>
        </table></div> : <p className="small muted">{filtering ? "Nothing matches the filter." : "No transactions with this supplier yet."}</p>}
      </div>
      <div className="card" id="items"><h2>Items purchased</h2>
        {itemRows.length ? <div className="tablewrap"><table>
          <thead><tr>{th("part_no", "Part no.", false, "isort", "idir", "items")}{th("description", "Item", false, "isort", "idir", "items")}{th("brand", "Brand", false, "isort", "idir", "items")}
            {th("qty", "Qty received", true, "isort", "idir", "items")}{cost && th("value", "Purchase value (AED)", true, "isort", "idir", "items")}{cost && th("last_price", "Last price", true, "isort", "idir", "items")}
            {th("receipts", "Receipts", true, "isort", "idir", "items")}{th("last_date", "Last received", false, "isort", "idir", "items")}</tr></thead>
          <tbody>{itemRows.map((r, k) => <tr key={(r.id ?? r.description) + k}><td>{r.id ? <Link href={`/stock/items/${r.id}`}>{r.part_no}</Link> : r.part_no}</td><td>{r.description}</td><td>{r.brand}</td>
            <td className="num">{D(r.qty).toString()}</td>{cost && <td className="num"><Money v={r.value} /></td>}{cost && <td className="num">{r.last_price != null ? <Money v={r.last_price} /> : ""}</td>}
            <td className="num">{r.receipts}</td><td className="small">{r.last_date ? d(r.last_date) : ""}</td></tr>)}</tbody>
          {cost && <tfoot><tr><th colSpan={4}>Total</th><th className="num"><Money v={itemRows.reduce((a, r) => a.plus(r.value ?? 0), D(0)).toFixed(2)} /></th><th colSpan={3}></th></tr></tfoot>}
        </table></div> : <p className="small muted">Nothing received from this supplier yet.</p>}
      </div>
      {editMaster && editRow && <div className="card" id="details"><h2>Details</h2><MasterForm def={editMaster.def} options={editMaster.options} mkey="suppliers" back={base} r={editRow} /></div>}
    </>
  );
}
