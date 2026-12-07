import { VinField } from "@/components/VinField";
import { MakeModel, NameSelect } from "@/components/CarFields";
import { requireCtx } from "@/lib/session";
import { getCustomer } from "@/lib/services/customers";
import { masters } from "@/lib/services/masters";
import { can } from "@/lib/access";
import { CustomerForm } from "@/components/CustomerForm";
import { addVehicleAction, driverAction, mergeCustomerAction, customerActiveAction } from "@/app/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Popup } from "@/components/Popup";
import { Flash, Link, LinkedText, PageHead, custName, plate, Plate, dt, label, Money, Status, d } from "@/components/ui";
import { textLinks } from "@/lib/services/text-links";
import { customerTransactions, customerFinance, sortHistory } from "@/lib/services/profile-history";

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { customer: c, vehicles, consents, drivers } = await getCustomer(ctx, id);
  const m = await masters(ctx);
  const tx = await customerTransactions(ctx, id);
  const fin = await customerFinance(ctx, id);
  const kinds = [...new Set(tx.map((t) => t.kind))];
  // Client, 4 Dec (Section A #5): the type is chosen with a Filter button (with dates), and every column sorts.
  const dOk = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const from = dOk(sp.from), to = dOk(sp.to);
  const filtered = tx.filter((t) => (!sp.tx || t.kind === sp.tx) && (!from || t.date >= from) && (!to || t.date <= to));
  const shown = sortHistory(filtered, sp.sort, sp.dir);
  const tl = await textLinks(ctx, shown.map((t) => t.note));
  const txq = (extra: Record<string, string>) => {
    const q = new URLSearchParams(Object.entries({ tx: sp.tx ?? "", from, to, sort: sp.sort ?? "", dir: sp.dir ?? "", ...extra }).filter(([, v]) => v));
    return `${`/customers/${id}`}${q.size ? `?${q}` : ""}#transactions`;
  };
  const th = (k: string, text: string, num = false) => {
    const on = sp.sort === k; const next = on && sp.dir === "asc" ? "desc" : on ? "asc" : k === "date" || k === "amount" ? "desc" : "asc";
    return <th className={num ? "num" : ""} aria-sort={on ? (sp.dir === "asc" ? "ascending" : "descending") : undefined}>
      <Link className="sorthead" href={txq({ sort: k, dir: next })} title={`Sort by ${text.toLowerCase()}`}>{text}{on ? (sp.dir === "asc" ? " ▲" : " ▼") : " ↕"}</Link></th>;
  };
  const filtering = !!(sp.tx || from || to);
  const back = `/customers/${id}`;
  const vdups = sp.vdups ? JSON.parse(sp.vdups) : null;
  const vf = sp.vform ? JSON.parse(sp.vform) : {};
  return (
    <>
      <PageHead title={custName(c)} sub={<>{`${c.customer_no} · ${c.mobile}${c.trn ? ` · TRN ${c.trn}` : ""} · `}{/* Client, 7 Dec: Active / Inactive. */}<span className={`pill ${c.active ? "green" : "grey"}`} data-testid="customer-status">{c.active ? "Active" : "Inactive"}</span></>}>
        {c.active && can(ctx, "customers", "create") && <Link className="btn" href={`/enquiries/new?customer=${id}`}>New enquiry</Link>}
        {ctx.currentBranchId && can(ctx, "jobs", "edit", ctx.currentBranchId) && <Link className="btn ghost" href={`/complaints/new?customer=${id}`}>Open a complaint</Link>}
        {/* Client, 7 Dec: "How can we edit a Customer Profile?": the details form is at the bottom; this opens it. */}
        {can(ctx, "customers", "edit") && <Link className="btn ghost" href="#details">Edit details</Link>}
        {can(ctx, "customers", "edit") && ctx.grants.some((g) => g.isAdmin) && c.active && !c.is_walk_in && (
          <Popup id="merge-customer" title="Merge this customer into another" label="Merge" className="btn ghost">
            <form action={mergeCustomerAction}>
              <input type="hidden" name="customer_id" value={id} />
              <p className="small">Use this when <b>{custName(c)}</b> ({c.customer_no}) is a duplicate. Its vehicles, enquiries, job cards, invoices,
                receipts, credit notes, advances and balance move to the customer you keep, and this one is deactivated and marked as merged.
                <b> A merge cannot be undone.</b></p>
              <div className="field"><label>Customer to keep: customer no. or mobile</label><input name="into" required placeholder="e.g. C1002 or 050 123 4567" /></div>
              <div className="field"><label>Reason</label><input name="reason" required placeholder="e.g. Same person, registered twice" /></div>
              <button className="btn red">Merge into that customer</button>
            </form>
          </Popup>)}
        {/* Client, 7 Dec: an inactive customer keeps every record but is not offered for new enquiries, quotations or sales. */}
        {can(ctx, "customers", "edit") && !c.is_walk_in && !c.merged_into && (
          <form action={customerActiveAction} className="inline"><input type="hidden" name="customer_id" value={id} /><input type="hidden" name="active" value={c.active ? "false" : "true"} />
            <ConfirmButton className="btn ghost" message={c.active ? "Make this customer inactive? Their history stays; they are no longer offered for new enquiries, quotations or sales." : "Make this customer active again?"}>{c.active ? "Make inactive" : "Make active"}</ConfirmButton></form>)}
      </PageHead>
      <Flash sp={sp} />
      {c.merged_into && <div className="flash warn">This customer was merged into <Link href={`/customers/${c.merged_into}`}>another customer</Link> on {dt(c.merged_at)}. Its records are there now.</div>}
      <div className="card">
        <h2>Vehicles</h2>
        {vehicles.length === 0 && <p className="small muted">No vehicle yet.</p>}
        {vehicles.length > 0 && <table>
          <thead><tr><th>Plate</th><th>Vehicle</th><th>VIN</th><th>Odometer</th></tr></thead>
          <tbody>{vehicles.map((v) => <tr key={v.id}><td><Link href={`/vehicles/${v.id}`} aria-label={plate(v)}><Plate v={v} /></Link></td><td>{v.make} {v.model} {v.model_year}</td><td>{v.vin ?? <span className="muted">n/a: {v.vin_missing_reason}</span>}</td><td className="num">{v.odometer?.toLocaleString()}</td></tr>)}</tbody>
        </table>}
        {/* Add vehicle is folded until needed (UAT, 2 Dec: a full empty form on every customer). */}
        {c.active && can(ctx, "customers", "create") && (
          <details open={!!vdups} style={{ marginTop: 10 }}><summary className="btn ghost sm" style={{ display: "inline-flex" }}>+ Add vehicle</summary>
          <form action={addVehicleAction} style={{ marginTop: 10 }}>
            {vdups && (
              <div className="flash warn"><b>Matches an existing vehicle:</b>
                <ul>{vdups.map((d: { id: string; kind: string; label: string }) => <li key={d.id}>{d.kind}: <a href={`/vehicles/${d.id}`}>{d.label}</a></li>)}</ul>
                {vdups.some((d: { kind: string }) => d.kind === "vin") ? "A duplicate VIN cannot be saved." : <>Plates can move between cars. To save anyway, give a reason: <input name="duplicate_reason" required /></>}
              </div>
            )}
            <input type="hidden" name="$back" value={back} /><input type="hidden" name="owner_customer_id" value={id} />
            <div className="row">
              <div className="field"><label>Registered in</label><select name="registered_in" required defaultValue={vf.registered_in ?? "AUH"}>{m.plates.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</select></div>
              <div className="field"><label>Plate code</label><input name="plate_code" defaultValue={vf.plate_code} placeholder="e.g. 5 or K" required /></div>
              <div className="field"><label>Plate number</label><input name="plate_number" defaultValue={vf.plate_number} required /></div>
              <VinField defaultValue={vf.vin} />
              <div className="field"><label>If no VIN, reason</label><input name="vin_missing_reason" defaultValue={vf.vin_missing_reason} /></div>
            </div>
            <div className="row">
              <MakeModel makes={m.makes} make={vf.make} model={vf.model} />
              <div className="field"><label>Year</label><input name="model_year" defaultValue={vf.model_year} inputMode="numeric" required /></div>
            </div>
            <div className="row">
              <NameSelect name="colour" label="Colour" values={m.colours} value={vf.colour} add="vehicle-colours" />
              <NameSelect name="insurance_company" label="Insurance company" values={m.insurers} value={vf.insurance_company} add="insurance-companies" />
              <div className="field"><label>Odometer</label><input name="odometer" defaultValue={vf.odometer} /></div>
              <div className="field"><label>Mulkiya expiry</label><input type="date" name="mulkiya_expiry" defaultValue={vf.mulkiya_expiry} /></div>
              <div className="shrink"><button className="btn green">Add vehicle</button></div>
            </div>
          </form>
          </details>
        )}
      </div>
      {/* Client, 4 Dec (Section A #5): the customer's balance (Dr or Cr) and orders not billed yet. */}
      {fin && <div className="card" id="finance">
        <h2>Finance</h2>
        <div className="row kpis">
          <div className="kpi"><div className="small muted">Balance</div><b className="num">{fin.side ? <><Money v={fin.balance} /> {fin.side}</> : "Nil"}</b>
            <div className="small muted">{fin.side === "Dr" ? "The customer owes us" : fin.side === "Cr" ? "We hold this for the customer" : "Nothing owed either way"}</div></div>
          <div className="kpi"><div className="small muted">Open invoices ({fin.openCount})</div><b className="num"><Money v={fin.openInvoices} /></b>
            {Number(fin.overdue) > 0 && <div className="small late-text">Overdue <Money v={fin.overdue} /></div>}</div>
          <div className="kpi"><div className="small muted">Held for the customer (Cr)</div><b className="num"><Money v={fin.held} /></b><div className="small muted">Deposits, overpayments and credits</div></div>
          <div className="kpi"><div className="small muted">Unbilled order value</div><b className="num"><Money v={fin.unbilled} /></b>
            <div className="small muted">Job cards ({fin.unbilledJobCount}) <Money v={fin.unbilledJobs} /> · Trade orders ({fin.unbilledTradeCount}) <Money v={fin.unbilledTrade} /></div></div>
          <div className="kpi"><div className="small muted">Credit limit</div><b className="num">{fin.terms > 0 ? <Money v={fin.creditLimit} /> : "Cash customer"}</b>
            {fin.creditLeft !== null && <div className={`small ${Number(fin.creditLeft) < 0 ? "late-text" : "muted"}`}>Left <Money v={fin.creditLeft} /> ({fin.terms} days)</div>}</div>
        </div>
        {can(ctx, "accounting", "view") && <p className="small" style={{ marginTop: 8 }}><Link href={`/accounts/statement?party=customer&id=${id}`}>Open the customer statement</Link></p>}
      </div>}
      {/* Client list, 4 Dec: every transaction of the customer, each opening its own screen. */}
      <div className="card" id="transactions">
        <div className="row" style={{ alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Transactions</h2>
          {tx.length > 0 && <details className="shrink filterbox" open={false}>
            <summary className="btn ghost sm">Filter{filtering ? " (on)" : ""}</summary>
            <form method="get" action={`${back}#transactions`} className="row" style={{ marginTop: 8, alignItems: "flex-end" }}>
              <div className="field"><label htmlFor="tx-type">Transaction type</label><select id="tx-type" name="tx" defaultValue={sp.tx ?? ""} data-add="off"><option value="">All types ({tx.length})</option>{kinds.map((k) => <option key={k} value={k}>{k} ({tx.filter((t) => t.kind === k).length})</option>)}</select></div>
              <div className="field"><label htmlFor="tx-from">From</label><input id="tx-from" type="date" name="from" defaultValue={from} /></div>
              <div className="field"><label htmlFor="tx-to">To</label><input id="tx-to" type="date" name="to" defaultValue={to} /></div>
              {sp.sort && <input type="hidden" name="sort" value={sp.sort} />}{sp.dir && <input type="hidden" name="dir" value={sp.dir} />}
              <div className="shrink"><button className="btn sm">Apply</button></div>
            </form>
          </details>}
          {filtering && <div className="shrink small">{[sp.tx, from && `from ${d(from)}`, to && `to ${d(to)}`].filter(Boolean).join(" · ")} · <Link href={txq({ tx: "", from: "", to: "" })}>Clear filter</Link></div>}
        </div>
        {shown.length > 0 ? <div className="tablewrap"><table>
          <thead><tr>{th("kind", "Type")}{th("doc_no", "Number")}{th("date", "Date")}{th("branch", "Branch")}{th("status", "Status")}{th("amount", "Amount (AED)", true)}{th("note", "Details")}</tr></thead>
          <tbody>{shown.map((t, k) => <tr key={t.kind + (t.doc_no ?? "") + k}><td>{t.kind}</td><td><Link href={t.href}>{t.doc_no ?? "pending"}</Link></td><td className="small">{d(t.date)}</td><td>{t.branch}</td>
            <td>{t.status ? <Status s={t.status} /> : ""}</td><td className="num">{t.amount != null ? <Money v={t.amount} /> : ""}</td><td className="small muted"><LinkedText text={t.note ?? ""} links={tl} /></td></tr>)}</tbody>
        </table></div> : <p className="small muted">{tx.length ? "No transactions match the filter." : "No transactions yet."}</p>}
      </div>
      {c.customer_type !== "individual" && <div className="card" id="drivers"><h2>Approved drivers</h2>
        <p className="small muted">People this account allows to bring in and collect its cars. Their names are offered at delivery.</p>
        {drivers.length > 0 ? <table><thead><tr><th>Name</th><th>Mobile</th><th>Licence no.</th><th>Status</th>{can(ctx, "customers", "edit") && <th></th>}</tr></thead><tbody>
          {drivers.map((d) => <tr key={d.id} className={d.active ? "" : "muted"}><td>{d.name}</td><td>{d.mobile ?? "—"}</td><td>{d.licence_no ?? "—"}</td><td>{d.active ? "Approved" : "Taken off"}</td>
            {can(ctx, "customers", "edit") && <td><form action={driverAction}><input type="hidden" name="$back" value={`${back}#drivers`} /><input type="hidden" name="driver_id" value={d.id} /><input type="hidden" name="active" value={d.active ? "0" : "1"} /><button className="btn ghost sm">{d.active ? "Take off the list" : "Put back"}</button></form></td>}</tr>)}
        </tbody></table> : <p className="muted small">No approved drivers yet.</p>}
        {can(ctx, "customers", "edit") && <form action={driverAction} style={{ marginTop: 10 }}>
          <input type="hidden" name="$back" value={`${back}#drivers`} /><input type="hidden" name="customer_id" value={id} />
          <div className="row">
            <div className="field"><label>Driver name</label><input name="name" required /></div>
            <div className="field"><label>Mobile</label><input name="mobile" inputMode="tel" /></div>
            <div className="field"><label>Licence no.</label><input name="licence_no" /></div>
            <div className="shrink"><button className="btn">Add driver</button></div>
          </div>
        </form>}
      </div>}
      {can(ctx, "customers", "edit") && <div className="card" id="details"><h2>Details</h2><CustomerForm back={back} countries={m.countries} titles={m.titles} lookups={m.lookups} terms={m.paymentTerms} c={c} dups={sp.dups ? JSON.parse(sp.dups) : undefined} /></div>}
      {consents.length > 0 && <div className="card"><h2>Consent history (PDPL)</h2>
        <table><tbody>{consents.map((x) => <tr key={x.id}><td>{x.consent ? "Opted in" : "Not opted in"}</td><td>{label(x.channel)}</td><td className="muted">{dt(x.at)}</td></tr>)}</tbody></table>
      </div>}
    </>
  );
}
