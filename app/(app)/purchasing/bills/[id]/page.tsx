import { PdfButton } from "@/components/PdfButton";
import { RecordHistory } from "@/components/RecordHistory";
import { docHistory } from "@/lib/services/history";
import { today } from "@/lib/services/stock";
import { requireCtx } from "@/lib/session";
import { textLinks } from "@/lib/services/text-links";
import { getBill, billPayInfo, PAY_STATUS_LABEL } from "@/lib/services/purchasing";
import { bankAccounts } from "@/lib/services/accounting";
import { payBillAction, billUseAdvanceAction } from "@/app/actions-accounting";
import { can, suppOk } from "@/lib/access";
import { Popup } from "@/components/Popup";
import { Flash, Link, LinkedText, Money, PageHead, Status, d, label, SuppLink, ItemLink } from "@/components/ui";
import { PurchTabs } from "@/components/PurchTabs";
import { D } from "@/lib/money";
import { ItemTag } from "@/components/ItemTag";
import { itemTags, tagOf } from "@/lib/services/item-tags";

export default async function BillPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const { bill, lines } = await getBill(ctx, id);
  const tl = await textLinks(ctx, lines.filter((l) => !l.link_item_id).map((l) => l.description));
  const cost = "grand_total" in bill;
  const tags = await itemTags(ctx, lines.map((l) => l.grn_line_id));
  // Client, 4 Dec: Unpaid / Paid on the bill, and paying it (or using an advance) from here.
  const pay = await billPayInfo(ctx, id);
  const canPay = bill.status === "posted" && pay.open !== null && Number(pay.open) > 0 && can(ctx, "accounting", "create", bill.branch_id);
  const banks = canPay ? await bankAccounts(ctx) : [];
  return (
    <>
      <PageHead title={`Supplier bill ${bill.doc_no}`} sub={<><SuppLink id={bill.supplier_id} ok={suppOk(ctx)}>{bill.supplier_name}</SuppLink>{` · invoice ${bill.supplier_invoice_no} of ${d(new Date(bill.invoice_date).toISOString().slice(0, 10))}${bill.import_declaration_no ? ` · Import Declaration No. ${bill.import_declaration_no}` : ""}`}</>}>
        <Link className="btn ghost sm" href={`/purchasing/suppliers/${bill.supplier_id}`}>Vendor profile</Link><Status s={bill.match_status} /><Status s={bill.status} />{pay.payStatus && <Status s={pay.payStatus} text={PAY_STATUS_LABEL[pay.payStatus]} />}<PdfButton kind="supplier_bill" id={bill.id} className="btn ghost sm" /></PageHead>
      <PurchTabs at="/purchasing/bills" />
      <Flash sp={sp} />
      {bill.status === "pending_approval" && <div className="flash warn">Does not match the order or receipt. Waiting for the accountant; nothing is posted yet.</div>}
      <div className="card">
        <table>
          <thead><tr><th>Line</th><th className="num">Qty</th>{cost && <th className="num">Unit price</th>}{cost && <th className="num">Net</th>}{cost && <th className="num">Received value</th>}{cost && <th className="num">VAT</th>}<th>Match</th></tr></thead>
          <tbody>{lines.map((l) => (
            <tr key={l.id}><td>{l.link_item_id && can(ctx, "stock", "view") ? <ItemLink id={l.link_item_id}>{l.description}</ItemLink> : <LinkedText text={l.description} links={tl} />}<ItemTag t={tagOf(tags, l)} />{l.expense_type && <div className="small muted">{label(l.expense_type)}</div>}</td><td className="num">{D(l.qty).toString()}</td>
              {cost && <td className="num"><Money v={l.unit_price} /></td>}{cost && <td className="num"><Money v={l.net_amount} /></td>}
              {cost && <td className="num">{l.received_value ? <Money v={l.received_value} /> : "—"}</td>}{cost && <td className="num"><Money v={l.vat_amount} /></td>}
              <td className="small">{l.match_note ? <span className="pill amber">{l.match_note}</span> : l.grn_line_id ? <span className="pill green">Matched</span> : "No order"}</td></tr>
          ))}</tbody>
          {cost && <tfoot><tr><td colSpan={3}>Total</td><td className="num"><Money v={bill.net_total} /></td><td></td><td className="num"><Money v={bill.vat_total} /></td><td className="num"><Money v={bill.grand_total} /></td></tr></tfoot>}
        </table>
      </div>
      {bill.status === "posted" && (
        <div className="card" id="pay"><h2>Payment</h2>
          <p>{pay.payStatus && <Status s={pay.payStatus} text={PAY_STATUS_LABEL[pay.payStatus]} />} {pay.open !== null && <>Open: <b>AED <Money v={pay.open} /></b></>}</p>
          {pay.payments.length > 0 && <table><thead><tr><th>Payment</th><th>Date</th><th>Method</th>{cost && <th className="num">Against this bill</th>}</tr></thead>
            <tbody>{pay.payments.map((x, k) => <tr key={x.id + k}><td>{x.doc_no}{x.cheque_status === "cancelled" && <span className="pill red">cancelled</span>}</td><td className="small">{d(new Date(x.doc_date).toISOString().slice(0, 10))}</td>
              <td className="small">{label(x.method)}{x.cheque_no ? ` ${x.cheque_no}` : x.reference ? ` · ${x.reference}` : ""}</td>{cost && <td className="num"><Money v={x.amount} /></td>}</tr>)}</tbody></table>}
          {canPay && <div className="row" style={{ marginTop: 10 }}>
            <div className="shrink"><Popup id="pay-bill" title={`Pay ${bill.doc_no} to ${bill.supplier_name}`} label="Pay this bill" className="btn green">
              <form action={payBillAction}>
                <input type="hidden" name="bill_id" value={id} /><input type="hidden" name="supplier_id" value={bill.supplier_id} /><input type="hidden" name="idempotency_key" value={crypto.randomUUID()} />
                <p className="small muted">The payment settles this bill. It is made by the branch you are working in; a bill of another branch is settled through inter-branch clearing. A cheque stays under cheques issued until the bank pays it.</p>
                <div className="row">
                  <div className="field"><label>Amount (AED)</label><input name="amount" inputMode="decimal" required defaultValue={pay.open ?? ""} /></div>
                  <div className="field"><label>Method</label><select name="method" data-add="off" data-search="off"><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="cash">Cash (petty cash)</option></select></div>
                  <div className="field"><label>From bank account</label><select name="bank_account_id" data-add="off">{banks.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.bank_name}</option>)}</select></div>
                </div>
                <div className="row">
                  <div className="field"><label>Transfer reference</label><input name="reference" /></div>
                  <div className="field"><label>Cheque no.</label><input name="cheque_no" /></div>
                  <div className="field"><label>Cheque date</label><input name="cheque_date" type="date" /></div>
                  <div className="field"><label>Payment date</label><input name="doc_date" type="date" defaultValue={today()} max={today()} title="An earlier date posts the payment on that day (backdated)" /></div>
                </div>
                <button className="btn green">Post payment</button>
              </form>
            </Popup></div>
          </div>}
          {canPay && pay.advances.length > 0 && <>
            <h3 style={{ marginTop: 14 }}>Advances paid to this supplier</h3>
            {pay.advances.map((a) => (
              <form key={a.id} action={billUseAdvanceAction} className="row" style={{ alignItems: "flex-end" }}>
                <input type="hidden" name="bill_id" value={id} /><input type="hidden" name="payment_id" value={a.id} />
                <div className="field"><label>Advance</label><div>{a.doc_no}{a.po_no ? ` · against ${a.po_no}` : " · on account"}{a.forThis && <span className="pill green">this order</span>} · AED <Money v={a.on_account} /> left</div></div>
                <div className="field"><label>Amount (blank = as much as possible)</label><input name="amount" inputMode="decimal" /></div>
                <div className="shrink"><button className="btn ghost">Use against this bill</button></div>
              </form>))}
          </>}
        </div>
      )}
      <RecordHistory rows={await docHistory(ctx, "supplier_bill", id)} />
    </>
  );
}
