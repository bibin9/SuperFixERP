import crypto from "node:crypto";
import { IntoLedgerFor } from "@/components/IntoLedger";
import { cookies } from "next/headers";
import { requireCtx } from "@/lib/session";
import { getCustomer, listCustomers } from "@/lib/services/customers";
import { masters } from "@/lib/services/masters";
import { quickSetup } from "@/lib/services/billing-quick";
import { fieldLevel } from "@/lib/access";
import { quickJobAction } from "@/app/actions-billing";
import { Flash, Link, PageHead, custName, plate } from "@/components/ui";
import { QuickAdd } from "@/components/QuickAdd";
import { QuickCap } from "@/components/QuickCap";
import { ConfirmButton } from "@/components/ConfirmButton";
import { LiveInit } from "@/components/LiveTotals";
import { quickSpec } from "@/lib/services/quick-add";
import { MAX_ODOMETER_KM, realOdometer } from "@/lib/validate";

const ROWS = 6;

/** Quick job (OT-02): a small job recorded, invoiced and paid on one screen. */
export default async function QuickJob({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const { limit } = await quickSetup(ctx);
  const sub = `For small jobs done while the customer waits, up to AED ${limit}. One step makes the job card, the invoice and the receipt.`;
  if (!sp.customer) {
    const customers = await listCustomers(ctx, sp.q ?? "");
    const qc = await quickSpec(ctx, "customer");
    return (
      <>
        <PageHead title="Quick job · choose the customer" sub={sub} />
        <Flash sp={sp} />
        <div className="card">
          <form className="row" style={{ marginBottom: 10 }}><div className="field"><label htmlFor="q">Find the customer</label><input id="q" name="q" defaultValue={sp.q} placeholder="Name, mobile or plate" /></div><button className="btn ghost shrink">Find</button>{qc && <div className="shrink"><QuickAdd spec={qc} go="/billing/quick?customer={id}" label="+ New customer" className="btn shrink" /></div>}</form>
          <table className="no-pager"><tbody>{customers.slice(0, 30).map((c) => <tr key={c.id}><td><Link href={`/billing/quick?customer=${c.id}`}>{custName(c)}</Link></td><td>{c.mobile}</td><td className="muted">{c.vehicles} vehicles</td></tr>)}</tbody></table>
        </div>
      </>
    );
  }
  const [{ customer, vehicles }, m] = await Promise.all([getCustomer(ctx, sp.customer), masters(ctx)]);
  // After an error the form comes back with what was typed (kept for ten minutes, this customer only).
  let dr: Record<string, string> = {};
  try { const raw = (await cookies()).get("sf_quick_draft")?.value; if (raw && sp.err) dr = JSON.parse(raw); } catch { dr = {}; }
  if (dr.customer_id !== customer.id) dr = {};
  const dv = (k: string, d = "") => dr[k] ?? d;
  const priceEdit = fieldLevel(ctx, "selling_price", ctx.currentBranchId ?? "") === "edit";
  const discEdit = fieldLevel(ctx, "discount", ctx.currentBranchId ?? "") === "edit";
  const one = vehicles.find((v) => v.id === sp.v) ?? (vehicles.length === 1 ? vehicles[0] : null);
  const [qv, qsvc, qitem] = await Promise.all([quickSpec(ctx, "vehicle"), quickSpec(ctx, "services"), quickSpec(ctx, "items")]);
  const services = [...m.services].sort((a, b) => Number(b.is_quick) - Number(a.is_quick) || a.name_en.localeCompare(b.name_en));
  return (
    <>
      <PageHead title="Quick job" sub={`${custName(customer)} · ${customer.mobile} · up to AED ${limit}`}>
        <Link className="btn ghost sm" href="/billing/quick">Other customer</Link>
      </PageHead>
      <Flash sp={sp} />
      {!vehicles.length ? <div className="flash warn">This customer has no car yet. {qv ? <QuickAdd spec={qv} owner={customer.id} go={`/billing/quick?customer=${customer.id}&v={id}`} label="+ Add the car" className="btn sm" /> : <Link href={`/customers/${customer.id}`}>Add one</Link>}</div> : (
        <>
        {/* UAT, 3 Dec: "make it very simple". The car, the lines (picked or just typed) and how they pay; the rest under
            More details; one floating button with the total. */}
        <form action={quickJobAction} className="card quickjob" id="quickjob-form" data-live-scope="">
          <input type="hidden" name="$back" value={`/billing/quick?customer=${customer.id}`} />
          <input type="hidden" name="customer_id" value={customer.id} /><input type="hidden" name="idempotency_key" value={crypto.randomUUID()} />
          <div className="row">
            <div className="field"><label>Car</label><select name="vehicle_id" required defaultValue={dv("vehicle_id", one?.id ?? "")}><option value="" disabled>Choose the car</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{plate(v)} · {v.make} {v.model}{v.odometer ? ` · last ${Number(v.odometer).toLocaleString()} km` : ""}</option>)}</select>
              {qv && <div style={{ marginTop: 4 }}><QuickAdd spec={qv} owner={customer.id} go={`/billing/quick?customer=${customer.id}&v={id}`} label="+ New car" /></div>}</div>
            <div className="field shrink" style={{ width: 170 }}><label>Odometer (km)</label><input name="odometer_in" type="number" min={realOdometer(one?.odometer) ?? 0} max={MAX_ODOMETER_KM} required defaultValue={dv("odometer_in")} placeholder={realOdometer(one?.odometer) ? `${one?.odometer} or more` : ""} /></div>
          </div>
          <h3>Work and parts</h3>
          <table className="no-pager quicklines">
            <thead><tr><th>Pick from the list, or type it</th><th className="num">Qty</th><th className="num">Price</th><th className="num qd">Discount</th><th className="num">Total</th></tr></thead>
            <tbody>{Array.from({ length: ROWS }, (_, i) => (
              <tr key={i} data-live="" data-rate="0.05" className={i >= 3 && !dv(`l${i}_pick`) && !dv(`l${i}_description`) ? "qmore" : undefined}>
                <td><div className="picker"><select name={`l${i}_pick`} data-f="pick" data-add="off" defaultValue={dv(`l${i}_pick`)} aria-label={`Line ${i + 1}: work or part`}>
                    <option value="">Pick the work or part…</option>
                    <optgroup label="Work (labour)">{services.map((x) => <option key={x.id} value={`svc:${x.id}`} data-price={x.labour_rate ?? ""} data-qty={x.standard_hours ?? 1}>{x.is_quick ? "★ " : ""}{x.name_en}</option>)}</optgroup>
                    <optgroup label="Parts and items">{m.items.map((x) => <option key={x.id} value={`item:${x.id}`} data-price={x.list_price ?? ""} data-qty="1">{x.part_no} · {x.description}{x.brand ? ` · ${x.brand}` : ""}</option>)}</optgroup>
                  </select>
                  {qsvc && <QuickAdd spec={qsvc} target={`l${i}_pick`} prefix="svc:" label="+ New work" />}{qitem && <QuickAdd spec={qitem} target={`l${i}_pick`} prefix="item:" label="+ New part" />}</div>
                  <input name={`l${i}_description`} data-f="typed" defaultValue={dv(`l${i}_description`)} placeholder="…or type the work or part (not on the list) and its price" aria-label={`Line ${i + 1}: typed work or part`} style={{ marginTop: 4 }} /></td>
                <td className="num"><input name={`l${i}_qty`} data-f="qty" defaultValue={dv(`l${i}_qty`)} placeholder="1" inputMode="decimal" className="numin" aria-label={`Line ${i + 1} quantity`} /></td>
                <td className="num"><input name={`l${i}_unit_price`} data-f="price" defaultValue={dv(`l${i}_unit_price`)} placeholder="List" inputMode="decimal" className="numin" aria-label={`Line ${i + 1} price`} /></td>
                <td className="num qd"><input name={`l${i}_discount_amount`} data-f="disc" defaultValue={dv(`l${i}_discount_amount`)} readOnly={!discEdit} placeholder="0.00" inputMode="decimal" className="numin" aria-label={`Line ${i + 1} discount`} /></td>
                <td className="num" data-lt="">0.00</td>
              </tr>))}</tbody>
            <tfoot><tr><td colSpan={5} style={{ textAlign: "right" }}>Before VAT <b data-sum="taxable">0.00</b> · VAT <b data-sum="vat">0.00</b> · Total AED <b data-sum="total">0.00</b></td></tr></tfoot>
          </table>
          <label className="small qmorebtn"><input type="checkbox" className="qmorelines" /> + More lines</label>
          <div className="row" style={{ marginTop: 10 }}>
            <div className="field"><label>Paid by</label><select name="method" defaultValue={dv("method")}>{m.paymentMethods.map((pm) => <option key={pm.code} value={pm.code}>{pm.name}</option>)}</select></div><IntoLedgerFor ledgers={m.intoLedgers} methods={m.paymentMethods} />
          </div>
          <details className="quickmore"><summary>More details: part payment, reference, discount, note</summary>
            <div className="row">
              <div className="field"><label>Payment</label><select name="pay" defaultValue={dv("pay", "full")}><option value="full">Paid in full now</option><option value="part">Part payment (amount below)</option><option value="later">Pay later (on account)</option></select></div>
              <div className="field"><label>Amount (part payment only)</label><input name="amount" inputMode="decimal" defaultValue={dv("amount")} /></div>
              <div className="field"><label>Reference</label><input name="reference" placeholder="Card slip or transfer" defaultValue={dv("reference")} /></div>
            </div>
            <div className="field"><label>Note (printed on the invoice)</label><input name="notes" defaultValue={dv("notes")} /></div>
            {discEdit && <label className="check"><input type="checkbox" className="qdisc" /> Show a discount column</label>}
            <label className="check"><input type="checkbox" name="handed_over" defaultChecked /> The customer takes the car now (recorded as handed over when paid in full)</label>
            <p className="small muted">★ marks quick services. An empty price uses the list price; a typed line needs its price. Parts are taken from the store when you post. Use a normal enquiry and job card for bigger work, up to AED {limit} here.</p>
          </details>
        </form>
        <LiveInit scope="quickjob-form" />
        <div className="card nextstep nextact">
          <div className="nextrow">
            <div><div className="small muted">Quick job</div><h2 style={{ margin: "2px 0" }}>Total AED <span data-sum="total" data-of="quickjob-form">0.00</span></h2><QuickCap form="quickjob-form" limit={Number(limit)} /></div>
            <div className="shrink"><ConfirmButton form="quickjob-form" className="btn green" message="Post this quick job? It makes the job card, the invoice and the receipt, and the invoice cannot be edited afterwards.">Post and take payment</ConfirmButton></div>
          </div>
        </div>
        </>
      )}
    </>
  );
}
