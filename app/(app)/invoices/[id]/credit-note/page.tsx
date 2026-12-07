import { requireCtx } from "@/lib/session";
import { getInvoice } from "@/lib/services/billing";
import { creditNoteAction } from "@/app/actions-billing";
import { Flash, Link, Money, PageHead, ItemLink } from "@/components/ui";
import { can } from "@/lib/access";
import { ConfirmButton } from "@/components/ConfirmButton";
import { withTx } from "@/lib/db";
import { D } from "@/lib/money";
import { ItemTag } from "@/components/ItemTag";
import { itemTags, tagOf } from "@/lib/services/item-tags";
import { BulkSet } from "@/components/BulkSet";

export default async function NewCreditNote({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { invoice: i, lines } = await getInvoice(ctx, id);
  const tags = await itemTags(ctx, lines.flatMap((l) => [l.item_id, l.job_line_id]));
  const reasons = await withTx(ctx, async (c) => (await c.query("SELECT code, name_en FROM lookup_value WHERE list = 'credit_note_reason' AND active ORDER BY sort")).rows);
  return (
    <>
      <PageHead title={`Credit note against ${i.doc_no}`} sub="Choose what to credit: a quantity, or a lower amount before VAT for a price correction. It goes to the branch manager for approval and gets its number when it posts.">
        <Link className="btn ghost" href={`/invoices/${id}`}>Back to invoice</Link>
      </PageHead>
      <Flash sp={sp} />
      <form action={creditNoteAction} className="card">
        <input type="hidden" name="invoice_id" value={id} />
        {lines.filter((l) => D(l.taxable_amount).minus(l.credited_amount).gt(0)).length > 1 && <BulkSet kind="fill" prefix="qty[" testId="bulk-credit-qty" title="Credit qty:" buttons={[{ label: "Everything left on every line", value: "full" }, { label: "Clear", value: "clear" }]} />}
        {lines.filter((l) => l.item_id).length > 1 && <BulkSet kind="select" prefix="stock[" testId="bulk-credit-goods" title="Goods:" buttons={[{ label: "All back into stock", value: "restock" }, { label: "All scrapped", value: "scrap" }, { label: "No goods back", value: "none" }]} />}
        <table>
          <thead><tr><th>Line</th><th className="num">Sold</th><th className="num">Left to credit</th><th className="num">Taxable left</th><th>Credit qty</th><th>Or amount before VAT</th><th>Goods</th></tr></thead>
          <tbody>{lines.map((l) => {
            const qtyLeft = D(l.qty).minus(l.credited_qty);
            const amtLeft = D(l.taxable_amount).minus(l.credited_amount);
            const done = amtLeft.lte(0);
            return (
              <tr key={l.id}><td>{l.line_no}. <ItemLink id={l.item_id} ok={can(ctx, "stock", "view")}>{l.description}</ItemLink><ItemTag t={tagOf(tags, l)} /></td><td className="num">{D(l.qty).toString()}</td><td className="num">{qtyLeft.toString()}</td><td className="num"><Money v={amtLeft.toFixed(2)} /></td>
                <td><input name={`qty[${l.id}]`} inputMode="decimal" disabled={done} data-full={qtyLeft.toString()} aria-label={`Credit quantity for line ${l.line_no}`} style={{ width: 80 }} /></td>
                <td><input name={`amount[${l.id}]`} inputMode="decimal" disabled={done} aria-label={`Credit amount for line ${l.line_no}`} style={{ width: 100 }} /></td>
                <td>{l.item_id ? <select name={`stock[${l.id}]`} defaultValue="none" aria-label={`Goods for line ${l.line_no}`}><option value="none">No goods back</option><option value="restock">Back into stock</option><option value="scrap">Returned, scrapped</option></select> : <span className="small muted">Service</span>}</td></tr>);
          })}</tbody>
        </table>
        <div className="row" style={{ marginTop: 12 }}>
          <div className="field"><label>Reason</label><select name="reason" data-add="list:credit_note_reason" required defaultValue=""><option value="" disabled>Choose</option>{reasons.map((r) => <option key={r.code} value={r.code}>{r.name_en}</option>)}</select></div>
          <div className="field" style={{ flex: 2 }}><label>Note (needed for Other)</label><input name="note" /></div>
        </div>
        <ConfirmButton className="btn" message="Send this credit note for approval?">Create credit note</ConfirmButton>
        <span className="small muted"> VAT is reversed on each credited line. If the invoice is already paid, the credit is held on the customer&apos;s account.</span>
      </form>
    </>
  );
}
