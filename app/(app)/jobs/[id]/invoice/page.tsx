import crypto from "node:crypto";
import { requireCtx } from "@/lib/session";
import { invoiceDraft } from "@/lib/services/billing";
import { postInvoiceAction, saveInvoiceLinesAction } from "@/app/actions-billing";
import { masters } from "@/lib/services/masters";
import { fieldLevel, can } from "@/lib/access";
import { Flash, Link, Money, PageHead, label, ItemLink } from "@/components/ui";
import { ConfirmButton } from "@/components/ConfirmButton";
import { D, fmtAED } from "@/lib/money";
import { ItemTag } from "@/components/ItemTag";
import { itemTags, tagOf } from "@/lib/services/item-tags";
import { BulkSet } from "@/components/BulkSet";

export default async function InvoiceDraft({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const d = await invoiceDraft(ctx, id);
  const m = await masters(ctx);
  const tags = await itemTags(ctx, d.lines.flatMap((l) => [l.item_id, l.job_line_id]));
  const priceEdit = fieldLevel(ctx, "selling_price", d.job.branch_id) === "edit";
  const discEdit = fieldLevel(ctx, "discount", d.job.branch_id) === "edit";
  const ready = d.checks.filter((c) => !c.text.startsWith("There are approved")).every((c) => c.ok);
  const kindName = d.kind === "simplified" ? "Simplified tax invoice" : "Tax invoice";
  const held = d.advances.filter((a) => a.job_card_id === id).reduce((s, a) => s.plus(a.open), D(0));
  return (
    <>
      <PageHead title={`Invoice · ${d.job.doc_no}`} sub="Change a quantity, price or discount in the lines, or add a line, then Save changes. Tick the lines to bill now; the rest can be billed separately.">
        <Link className="btn ghost" href={`/jobs/${id}`}>Back to job</Link>
      </PageHead>
      <Flash sp={sp} />
      {/* All checks passed: one line, details on a tap. Something wrong: shown open with the problem first. */}
      <details className="card fold" open={d.checks.some((c) => !c.ok)}><summary><h2>{d.checks.every((c) => c.ok) ? "Checks: all passed ✓" : `Checks: ${d.checks.filter((c) => !c.ok).length} to fix before posting`}</h2></summary>
        <ul className="checks">{[...d.checks].sort((a, b) => Number(a.ok) - Number(b.ok)).map((c) => <li key={c.text} className={c.ok ? "ok" : "no"}>{c.text}</li>)}</ul>
      </details>
      {!d.lines.length ? (
        <div className="card"><p className="muted">Everything approved on this job is already billed. <Link href={`/jobs/${id}`}>Back to the job card</Link> to see its invoices.</p></div>
      ) : (
        <form action={postInvoiceAction} className="card">
          <input type="hidden" name="job_id" value={id} /><input type="hidden" name="idempotency_key" value={crypto.randomUUID()} />
          {d.lines.length > 1 && <BulkSet kind="check" name="line_id" testId="bulk-invoice-lines" title="Lines to bill:" buttons={[{ label: "Select all", value: "on" }, { label: "Clear", value: "off" }]} />}
          <table className="invlines" data-live-scope="">
            <thead><tr><th>Bill</th><th>Line</th><th>Type</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Discount</th><th className="num">Taxable</th><th className="num">VAT</th><th className="num">Total</th></tr></thead>
            <tbody>{d.lines.map((l) => (
              <tr key={l.job_line_id} data-live="" data-qty={String(l.qty)} data-price={String(l.unit_price)} data-disc={D(l.line_discount).plus(l.doc_discount_share).toFixed(2)}
                data-rate={D(l.taxable_amount).gt(0) ? D(l.vat_amount).div(l.taxable_amount).toDecimalPlaces(2).toString() : "0.05"}><td><input type="checkbox" name="line_id" value={l.job_line_id} defaultChecked aria-label={`Bill ${l.description}`} /></td>
                <td><ItemLink id={l.item_id} ok={can(ctx, "stock", "view")}>{l.description}</ItemLink><ItemTag t={tagOf(tags, l)} /></td><td>{label(l.line_type)}</td>
                <td className="num"><input data-f="qty" name={`qty.${l.job_line_id}`} defaultValue={D(l.qty).toString()} inputMode="decimal" className="numin" aria-label={`Quantity of ${l.description}`} /></td>
                <td className="num"><input data-f="price" name={`price.${l.job_line_id}`} defaultValue={D(l.unit_price).toFixed(2)} inputMode="decimal" className="numin" readOnly={!priceEdit} title={priceEdit ? undefined : "You cannot change the selling price"} aria-label={`Unit price of ${l.description}`} /></td>
                <td className="num"><input data-f="disc" name={`disc.${l.job_line_id}`} defaultValue={D(l.line_discount).plus(l.doc_discount_share).toFixed(2)} inputMode="decimal" className="numin" readOnly={!discEdit} title={discEdit ? undefined : "You cannot give a discount"} aria-label={`Discount on ${l.description}`} /></td>
                <td className="num" data-lt="">{fmtAED(l.taxable_amount)}</td><td className="num" data-lvat="">{fmtAED(l.vat_amount)}</td><td className="num" data-ltot="">{fmtAED(l.line_total)}</td></tr>
            ))}
              <tr className="addline"><td></td>
                <td colSpan={2}>
                  <select name="new_line_type" defaultValue="" aria-label="New line type"><option value="">+ Add a line…</option><option value="labour">Labour (service)</option><option value="part">Part</option><option value="consumable">Consumable</option><option value="outside">Outside work</option></select>
                  {/* Line check, 3 Dec: only the picker for the chosen type shows (the part was typed into the service box). */}
                  <div className="al-svc"><select name="new_service_id" defaultValue="" aria-label="Service"><option value="">Choose the service</option>{m.services.map((x) => <option key={x.id} value={x.id}>{x.name_en}</option>)}</select></div>
                  <div className="al-item"><select name="new_item_id" defaultValue="" aria-label="Part"><option value="">Choose the part</option>{m.items.map((x) => <option key={x.id} value={x.id}>{x.part_no} · {x.description}{x.brand ? ` · ${x.brand}` : ""}</option>)}</select></div>
                  <div className="al-desc"><input name="new_description" placeholder="What was done (outside work)" aria-label="New line description" /></div>
                </td>
                <td className="num"><input name="new_qty" placeholder="1" inputMode="decimal" className="numin" aria-label="New line quantity" /></td>
                <td className="num"><input name="new_unit_price" placeholder="List price" inputMode="decimal" className="numin" aria-label="New line price" /></td>
                <td className="num"><input name="new_discount_amount" placeholder="0.00" inputMode="decimal" className="numin" readOnly={!discEdit} aria-label="New line discount" /></td>
                <td colSpan={3} className="small muted">The new line is added to the totals when you save.</td></tr>
            </tbody>
            <tfoot>{discEdit && <tr><td colSpan={6} style={{ textAlign: "right" }}><label htmlFor="total_discount">Discount on the total (AED, before VAT)</label>
                <div className="small muted">Shared over the ticked lines when you save or post.</div></td>
                <td className="num"><input id="total_discount" name="total_discount" data-f="tdisc" placeholder="0.00" inputMode="decimal" className="numin" /></td><td colSpan={2} /></tr>}
              <tr><td colSpan={6}>{discEdit ? "Total after the discount (AED)" : "All lines (AED)"}</td><td className="num" data-sum="taxable">{fmtAED(d.taxable)}</td><td className="num" data-sum="vat">{fmtAED(d.vat)}</td><td className="num" data-sum="total">{fmtAED(d.total)}</td></tr></tfoot>
          </table>
          <div style={{ marginTop: 8 }}><button className="btn" formAction={saveInvoiceLinesAction}>Save changes</button>
            <span className="small muted"> Changes are recorded as approved by you at the counter. Parts added are taken from the store.</span></div>
          <h3 style={{ marginTop: 16 }}>Bill to</h3>
          <div className="grid2">
            <div>
              <label className="check"><input type="radio" name="bill_to" value="customer" defaultChecked /> The customer: <b>{d.billToDefault}</b>{d.customer.trn && <> · TRN {d.customer.trn}</>}</label>
              <label className="check"><input type="radio" name="bill_to" value="fleet" /> Another company pays (fleet, leasing or insurance account)</label>
              <div className="field" style={{ marginLeft: 24 }}><select name="fleet_customer_id" defaultValue="" aria-label="Fleet account"><option value="">Choose the company</option>
                {d.fleets.map((f) => <option key={f.id} value={f.id}>{f.company_name}{Number(f.payment_terms_days) > 0 ? ` · ${f.payment_terms_days} days` : ""}</option>)}</select></div>
              <label className="check"><input type="radio" name="bill_to" value="warranty" /> Warranty claim (no tax invoice; the parts cost goes to warranty)</label>
              <div className="field" style={{ marginLeft: 24 }}><input name="claim_ref" placeholder="Maker's or supplier's claim reference" aria-label="Claim reference" /></div>
            </div>
            <div>
              <div className="field"><label>Note printed on the invoice</label><input name="notes" placeholder="Optional" /></div>
              <p className="small">Printed as: <b>{kindName}</b>. {d.kind === "simplified" ? "Allowed because the buyer has no TRN or the invoice is within the simplified limit." : "Full tax invoice with the buyer's details."}</p>
              {d.job.lpo_no && <p className="small">LPO {d.job.lpo_no} is printed on the invoice.</p>}
              {held.gt(0) && <p className="small">AED {held.toFixed(2)} paid in advance on this job is applied to the customer's invoice automatically.</p>}
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            <ConfirmButton className="btn green" disabled={!ready} message="Post this invoice? It gets the next number and cannot be edited or deleted afterwards.">Post invoice</ConfirmButton>
            <span className="small muted"> Posting gives the next invoice number for this branch and cannot be undone; corrections are made with a credit note.</span>
          </div>
        </form>
      )}
    </>
  );
}
