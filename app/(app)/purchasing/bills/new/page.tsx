import { requireCtx } from "@/lib/session";
import { unbilledLines, supplierImportInfo } from "@/lib/services/purchasing";
import { masters } from "@/lib/services/masters";
import { billAction } from "@/app/actions-ops";
import { Flash, Money, PageHead, ItemLink } from "@/components/ui";
import { can } from "@/lib/access";
import { PurchTabs } from "@/components/PurchTabs";
import { today } from "@/lib/services/stock";
import { D } from "@/lib/money";
import { ItemTag } from "@/components/ItemTag";
import { itemTags, tagOf } from "@/lib/services/item-tags";
import { BulkSet } from "@/components/BulkSet";

export default async function NewBill({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [open, m] = await Promise.all([unbilledLines(ctx, sp.supplier_id), masters(ctx)]);
  const tags = await itemTags(ctx, open.map((l) => l.id));
  const imp = await supplierImportInfo(ctx, sp.supplier_id, sp.po);
  const sup = m.suppliers.find((s) => s.id === sp.supplier_id);
  const types = m.lookups.filter((l) => l.list === "expense_type");
  // What was received is billed as received (UAT, 2 Dec): opened from a purchase order, or when only one receipt is
  // open, its quantities and costs are filled in; the user only types the supplier's invoice number.
  const receipts = new Set(open.map((l) => l.grn_no));
  const fill = (l: { grn_no: string; po_no: string }) => (sp.po ? l.po_no === sp.po : sp.grn ? l.grn_no === sp.grn : receipts.size === 1);
  return (
    <>
      <PageHead title={`Supplier bill · ${sup?.name_en ?? ""}`} sub="What was received is filled in from the receipt: check it against the supplier's invoice and clear any line not on this bill. Lines that are not stock (e.g. a service) go to an expense account." />
      <PurchTabs at="/purchasing/bills" />
      <Flash sp={sp} />
      <form action={billAction} className="card">
        <input type="hidden" name="supplier_id" value={sp.supplier_id} />
        <div className="row"><div className="field"><label>Supplier invoice no.</label><input name="supplier_invoice_no" required /></div>
          <div className="field"><label>Invoice date</label><input type="date" name="invoice_date" defaultValue={today()} required /></div>
          {imp.isImport && <div className="field"><label htmlFor="import_declaration_no">Import Declaration No. (imports)</label><input id="import_declaration_no" name="import_declaration_no" defaultValue={imp.declarationNo ?? ""} maxLength={40} placeholder="Taken from the purchase order if left empty" /></div>}</div>
        <h3>Received and not yet billed</h3>
        {open.length > 1 && <BulkSet kind="fill" prefix="bq[" testId="bulk-bill-lines" title="Billed qty:" buttons={[{ label: "Bill every open line in full", value: "full" }, { label: "Clear", value: "clear" }]} />}
        <table><thead><tr><th>Receipt</th><th>Item</th><th className="num">Open qty</th><th className="num">Received at</th><th>Billed qty</th><th>Bill unit price</th></tr></thead>
          <tbody>{open.map((l) => (
            <tr key={l.id}><td>{l.grn_no}<div className="small muted">{l.po_no}</div></td><td><ItemLink id={l.item_id} ok={can(ctx, "stock", "view")}>{l.part_no}</ItemLink><div className="small muted">{l.description}</div><ItemTag t={tagOf(tags, l)} /></td>
              <td className="num">{D(l.open_qty).toString()}</td><td className="num">{"unit_cost" in l ? <Money v={l.unit_cost} /> : "—"}</td>
              <td><input name={`bq[${l.id}]`} placeholder={D(l.open_qty).toString()} defaultValue={fill(l) ? D(l.open_qty).toString() : ""} style={{ width: 90, minWidth: 70 }} /></td>
              <td><input name={`bp[${l.id}]`} defaultValue={"unit_cost" in l ? D(l.unit_cost).toString() : ""} style={{ width: 110, minWidth: 80 }} /></td></tr>
          ))}{!open.length && <tr><td colSpan={6} className="muted">Nothing received from this supplier is waiting for a bill.</td></tr>}</tbody></table>
        <h3 style={{ marginTop: 16 }}>Other lines (not stock)</h3>
        {[0, 1].map((i) => (
          <div className="row" key={i}>
            <div className="field"><label>Description</label><input name="x_description" /></div>
            <div className="field"><label>Expense type</label><select name="x_expense_type">{types.map((t) => <option key={t.code} value={t.code}>{t.name_en}</option>)}</select></div>
            <div className="field shrink" style={{ width: 80 }}><label>Qty</label><input name="x_qty" placeholder="1" /></div>
            <div className="field shrink" style={{ width: 120 }}><label>Unit price</label><input name="x_unit_price" /></div>
            <div className="field shrink" style={{ width: 100 }}><label>Tax</label><select name="x_vat_code" defaultValue="SR">{m.taxCodes.map((t) => <option key={t.code} value={t.code}>{t.code}</option>)}</select></div>
          </div>
        ))}
        <button className="btn" style={{ marginTop: 10 }}>Save and match</button>
      </form>
    </>
  );
}
