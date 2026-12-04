import { requireCtx } from "@/lib/session";
import { QuickAdd } from "@/components/QuickAdd";
import { quickSpec, canQuickAdd } from "@/lib/services/quick-add";
import { getCustomer, listCustomers } from "@/lib/services/customers";
import { masters } from "@/lib/services/masters";
import { complaintList } from "@/lib/services/bundles";
import { ComplaintPicker } from "@/components/ComplaintPicker";
import { createEnquiryAction } from "@/app/actions";
import { Flash, Link, PageHead, custName, plate } from "@/components/ui";

export default async function NewEnquiry({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [m, complaints] = await Promise.all([masters(ctx), complaintList(ctx)]);
  const src = m.lookups.filter((l) => l.list === "enquiry_source");
  // Enquiries belong to the branch picked at the top. A branch with no technicians (Head Office) cannot do the work.
  const here = m.branches.find((x) => x.id === ctx.currentBranchId);
  const noWorkshop = here && !m.technicians.length ? <div className="flash warn">You are working in <b>{here.name_en}</b>, which has no technicians, so its job cards cannot be assigned. If the car is at a workshop branch, pick that branch at the top of the screen first.</div> : null;
  // New quotation (UAT, 2 Dec) is this same form: the enquiry is made in the background and the quotation opens.
  const quote = sp.quote === "1";
  const arrived = sp.arrived === "1";
  const qs = `${quote ? "&quote=1" : ""}${arrived ? "&arrived=1" : ""}`;
  const word = quote ? "New quotation" : "New enquiry";
  // Follow up tomorrow at this time unless changed.
  const tomorrow = new Date(Date.now() + 86_400_000 + 4 * 3_600_000).toISOString().slice(0, 16);
  const details = (
    <>
      {/* The customer's complaints say what the enquiry is about ("Service asked about" is no longer asked). */}
      <div className="field"><label>Customer's concern</label><ComplaintPicker list={complaints} required canAdd={canQuickAdd(ctx, "complaints")} /></div>
      <div className="row">
        <div className="field"><label>Source</label><select name="source" data-add="list:enquiry_source" required>{src.map((s) => <option key={s.code} value={s.code}>{s.name_en}</option>)}</select></div>
        <div className="field"><label>Follow up at</label><input type="datetime-local" name="follow_up_at" defaultValue={tomorrow} required /></div>
      </div>
      <div className="field"><label>Internal note <span className="muted small">(staff only, not sent to the customer)</span></label><textarea name="notes" /></div>
    </>
  );
  if (!sp.customer) {
    const customers = await listCustomers(ctx, sp.q ?? "");
    const qc = await quickSpec(ctx, "customer");
    return (
      <>
        <PageHead title={`${word} · step 1: customer`} sub="Find the customer, add a new one, or note a contact for a quick phone enquiry." />
        {noWorkshop}
        <Flash sp={sp} />
        <div className="card">
          <form className="row" style={{ marginBottom: 10 }}>{quote && <input type="hidden" name="quote" value="1" />}{arrived && <input type="hidden" name="arrived" value="1" />}<div className="field"><label htmlFor="q">Find the customer</label><input id="q" name="q" defaultValue={sp.q} placeholder="Name or mobile" /></div><button className="btn ghost shrink">Find</button>{qc ? <div className="shrink"><QuickAdd spec={qc} go={`/enquiries/new?customer={id}${qs}`} label="+ New customer" className="btn shrink" /></div> : <Link className="btn shrink" href="/customers/new">New customer</Link>}</form>
          <table><tbody>{customers.map((c) => <tr key={c.id}><td><Link href={`/enquiries/new?customer=${c.id}${qs}`}>{custName(c)}</Link></td><td>{c.mobile}</td><td className="muted">{c.vehicles} vehicles</td></tr>)}</tbody></table>
        </div>
        {!quote && <div className="card"><h2>Contact only (no customer record yet)</h2>
          <form action={createEnquiryAction}><input type="hidden" name="$back" value="/enquiries/new" />
            <div className="row"><div className="field"><label>Contact name</label><input name="contact_name" required /></div><div className="field"><label>Contact mobile</label><input name="contact_mobile" required /></div></div>
            {details}
            <button className="btn">Save enquiry</button>
            <p className="small muted">Before a quotation can be made, pick or add the customer and the vehicle on the enquiry.</p>
          </form>
        </div>}
      </>
    );
  }
  const { customer, vehicles } = await getCustomer(ctx, sp.customer);
  const qv = await quickSpec(ctx, "vehicle");
  return (
    <>
      <PageHead title={`${word} · step 2: vehicle and complaints`} sub={`${custName(customer)} · ${customer.mobile}`} />
      {noWorkshop}
      <Flash sp={sp} />
      {!vehicles.length && <div className="flash warn">This customer has no vehicle yet. {qv ? <>Add it with <b>+ New car</b> below to quote for it.</> : <><Link href={`/customers/${customer.id}`}>Add one</Link> to quote for it.</>}</div>}
      <div className="card">
        <form action={createEnquiryAction}>
          <input type="hidden" name="$back" value={`/enquiries/new?customer=${customer.id}${qs}`} /><input type="hidden" name="customer_id" value={customer.id} />
          {quote && <input type="hidden" name="$quote" value="1" />}
          <div className="field"><label>Vehicle</label><div className="picker"><select name="vehicle_id" defaultValue={sp.vehicle ?? (vehicles.length === 1 ? vehicles[0].id : undefined)} required={quote}><option value="">{quote ? "Choose the car" : "Not known yet"}</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{plate(v)} · {v.make} {v.model}</option>)}</select>
            {qv && <QuickAdd spec={qv} target="vehicle_id" owner={customer.id} label="+ New car" />}</div></div>
          {details}
          {/* UAT, 3 Dec: odometer, fuel and valuables only when the car has arrived. */}
          <details open={arrived} className="arrived"><summary><b>The car is here</b> <span className="muted small">odometer, fuel and valuables (needed before the job card)</span></summary>
          <div className="row">
            <div className="field"><label>Odometer (km)</label><input name="odometer_in" inputMode="numeric" /></div>
            <div className="field"><label>Fuel level (0 to 8 eighths)</label><input name="fuel_level" type="number" min={0} max={8} /></div>
          </div>
          <div className="row">
            <div className="field"><label>Valuables in the car</label><textarea name="valuables" /></div>
          </div>
          </details>
          <button className="btn green">{quote ? "Create quotation" : "Save enquiry"}</button>
          {quote && <p className="small muted">The enquiry is saved with it, and the quotation opens with the standard work for these complaints.</p>}
        </form>
      </div>
    </>
  );
}
