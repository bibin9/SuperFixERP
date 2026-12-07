import { PdfButton } from "@/components/PdfButton";
import { ScanBox } from "@/components/ScanBox";
import { RecordHistory } from "@/components/RecordHistory";
import { QuickAdd } from "@/components/QuickAdd";
import { quickSpec } from "@/lib/services/quick-add";
import { docHistory } from "@/lib/services/history";
import { requireCtx } from "@/lib/session";
import { getPo, poMoney, PO_STAGE_LABEL, PAY_STATUS_LABEL } from "@/lib/services/purchasing";
import { poAdvanceAction } from "@/app/actions-ops";
import { bankAccounts, cashBankLedgers } from "@/lib/services/accounting";
import { canSee } from "@/lib/access";
import { masters } from "@/lib/services/masters";
import { can, suppOk } from "@/lib/access";
import { poLineAction, poStepAction, poSaveOrderAction, poImportDeclarationAction } from "@/app/actions-ops";
import { isImportSupplier } from "@/lib/services/purchasing";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Popup } from "@/components/Popup";
import { Flash, Link, Money, PageHead, Status, d, dt, label, ItemLink, SuppLink } from "@/components/ui";
import { PurchTabs } from "@/components/PurchTabs";
import { D, fmtAED } from "@/lib/money";
import { today } from "@/lib/services/stock";
import { isNonStockLine } from "@/lib/services/purchasing";
import { ItemTag } from "@/components/ItemTag";
import { itemTags, tagOf } from "@/lib/services/item-tags";
import { BulkSet } from "@/components/BulkSet";

export default async function PoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const [{ po, lines, grns, grnLines, returns, returnReasons, approvals, needsApproval }, m] = await Promise.all([getPo(ctx, id), masters(ctx)]);
  const qi = await quickSpec(ctx, "items");
  const tags = await itemTags(ctx, lines.map((l) => l.item_id));
  const b = po.branch_id;
  const cost = "grand_total" in po;
  const editable = ["draft", "rejected", "approved"].includes(po.status) && !lines.some((l) => D(l.received_qty).gt(0)) && (can(ctx, "purchasing", "create", b) || can(ctx, "purchasing", "edit", b));
  const receivable = ["approved", "partly_received"].includes(po.status) && (can(ctx, "stock", "create", b) || can(ctx, "purchasing", "edit", b));
  // Client, 4 Dec: bills, payment status, advances against the order and the ledger effect of each step.
  const money = await poMoney(ctx, id);
  const canPay = can(ctx, "accounting", "create", b) && !["cancelled", "rejected"].includes(po.status);
  const banks = canPay ? await bankAccounts(ctx) : [];
  const ledgers = canPay ? await cashBankLedgers(ctx) : [];
  return (
    <>
      <PageHead title={`Purchase order ${po.doc_no}`} sub={<><SuppLink id={po.supplier_id} ok={suppOk(ctx)}>{po.supplier_name}</SuppLink>{` · ${po.branch_code} · Order date ${po.doc_date ? d(String(po.doc_date).slice(0, 10)) : "—"}${po.terms ? ` · ${po.terms}` : ""}`}</>}><Status s={po.stage ?? po.status} text={PO_STAGE_LABEL[po.stage]} />{po.pay_status && <Status s={po.pay_status} text={PAY_STATUS_LABEL[po.pay_status]} />}<PdfButton kind="purchase_order" id={po.id} label="Download PO as PDF" className="btn ghost sm" /><Link className="btn ghost sm" href={`/purchasing/suppliers/${po.supplier_id}`}>Vendor profile</Link></PageHead>
      <PurchTabs at="/purchasing" />
      <Flash sp={sp} />
      {/* Client, 4 Dec: once the order is saved, two plain next steps: receive the goods now, or keep it pending receipt. */}
      {receivable && (
        <div className="card po-nextcard" id="po-next">
          <div className="row" style={{ alignItems: "center" }}>
            <div><b>{po.status === "approved" ? "Saved. What next?" : "Part of the order has arrived."}</b><div className="small muted">Receive the parts into stock when they arrive, or keep the order as pending receipt and receive it later from Purchase orders.</div></div>
            <div className="shrink"><a className="btn green" href="#receive">Receive into stock</a></div>
            <div className="shrink"><Link className="btn ghost" href={`/purchasing?status=pending_receipt&ok=${encodeURIComponent(`${po.doc_no} kept as pending receipt`)}`}>Pending receipt</Link></div>
          </div>
        </div>
      )}
      {isImportSupplier({ country_code: po.supplier_country, reverse_charge: po.supplier_rc }) && (
        <div className="card" id="import-declaration"><h2>Import</h2>
          {po.status !== "cancelled" && (can(ctx, "purchasing", "create", b) || can(ctx, "purchasing", "edit", b)) ? (
            <form action={poImportDeclarationAction} className="row" style={{ alignItems: "flex-end" }}><input type="hidden" name="po_id" value={id} />
              <div className="field"><label htmlFor="import_declaration_no">Import Declaration No.</label><input id="import_declaration_no" name="import_declaration_no" defaultValue={po.import_declaration_no ?? ""} maxLength={40} placeholder="Customs declaration number" /></div>
              <div className="shrink"><button className="btn ghost">Save</button></div>
            </form>
          ) : <p>Import Declaration No.: <b>{po.import_declaration_no ?? "—"}</b></p>}
          <p className="small muted">For imports only: this supplier is outside the UAE. The supplier bill for these goods takes this number.</p>
        </div>
      )}
      {["draft", "rejected", "approved"].includes(po.status) && !lines.some((l) => D(l.received_qty).gt(0)) && (can(ctx, "purchasing", "create", b) || can(ctx, "purchasing", "edit", b)) && (
        <form action={poStepAction} className="card row" style={{ alignItems: "flex-end" }}><input type="hidden" name="po_id" value={id} />
          <div className="field" style={{ maxWidth: 220 }}><label htmlFor="po-date">Order date</label><input id="po-date" name="doc_date" type="date" defaultValue={String(po.doc_date ?? "").slice(0, 10)} max={today()} /></div>
          <div className="shrink"><button className="btn ghost" name="step" value="date">Save date</button></div>
          <div className="small muted">For an order placed on an earlier day (backdated). The date received and the bill date are chosen when you receive and bill.</div>
        </form>
      )}
      {po.status === "approved" && editable && needsApproval && <div className="flash warn">Approved. Changing a line sends the order back for approval.</div>}
      <div className="card">
        {/* Lines are changed in the table itself (UAT, 2 Dec): edit qty, price, discount or tax in place, and add a line in the
            empty row at the bottom: pick the item first. */}
        <div className="tablewrap" data-live-scope=""><table className="linetable">
          <thead><tr><th>#</th><th>Item</th><th>For job</th><th className="num">Qty</th><th className="num">Received</th>{cost && <th className="num">Unit price</th>}{cost && <th className="num">Discount</th>}<th>Tax</th>{cost && <th className="num">Net</th>}{cost && <th className="num">VAT</th>}<th><span className="vh">Actions</span></th></tr></thead>
          <tbody>{lines.map((l) => {
            const ed = editable && !D(l.received_qty).gt(0);
            return (
            <tr key={l.id} {...(cost ? { "data-live": "", "data-qty": String(l.qty), "data-price": String(l.unit_price), "data-disc": String(l.discount ?? 0), "data-rate": String(m.taxCodes.find((t) => t.code === l.vat_code)?.rate ?? 0) } : {})}><td>{l.line_no}</td><td><ItemLink id={l.item_id} ok={can(ctx, "stock", "view")}>{l.description}</ItemLink>{isNonStockLine(l) && <> <span className="pill grey" title="Not a stock item: received without a stock movement, then billed">Non-stock</span></>}<ItemTag t={tagOf(tags, l)} /></td><td>{l.job_id ? <Link href={`/jobs/${l.job_id}`}>{l.job_no}</Link> : "—"}</td>
              <td className="num">{ed ? <input form="po-lines" data-f="qty" name={`ln.${l.id}.qty`} defaultValue={D(l.qty).toString()} inputMode="decimal" aria-label="Quantity" style={{ width: 80, minWidth: 60 }} /> : D(l.qty).toString()}</td><td className="num">{D(l.received_qty).toString()}</td>
              {cost && <td className="num">{ed ? <input form="po-lines" data-f="price" name={`ln.${l.id}.unit_price`} defaultValue={D(l.unit_price).toFixed(2)} inputMode="decimal" aria-label="Unit price" style={{ width: 100, minWidth: 70 }} /> : <Money v={l.unit_price} />}</td>}
              {cost && <td className="num">{ed ? <input form="po-lines" data-f="disc" name={`ln.${l.id}.discount`} defaultValue={D(l.discount ?? 0).toFixed(2)} inputMode="decimal" aria-label="Discount" style={{ width: 80, minWidth: 60 }} /> : <Money v={l.discount} />}</td>}
              <td>{ed ? <select form="po-lines" data-f="vat" name={`ln.${l.id}.vat_code`} data-search="off" defaultValue={l.vat_code} aria-label="Tax">{m.taxCodes.map((t) => <option key={t.code} value={t.code} data-rate={String(t.rate ?? 0)}>{t.code}</option>)}</select> : l.vat_code}</td>
              {cost && <td className="num"><span className="num" data-lt="">{fmtAED(l.net_amount)}</span></td>}{cost && <td className="num"><span className="num" data-lvat="">{fmtAED(l.vat_amount)}</span></td>}
              <td style={{ whiteSpace: "nowrap" }}>{ed && <form action={poLineAction} data-keep-place style={{ display: "inline" }}><input type="hidden" name="po_id" value={id} /><button name="remove" value={l.id} className="btn ghost sm" formNoValidate>Remove</button></form>}</td></tr>
            );
          })}{!lines.length && !editable && <tr><td colSpan={11} className="muted">No lines yet.</td></tr>}
          {editable && (
            <tr className="newline" data-scan-scope>
              <td className="muted">+</td>
              <td><div className="picker"><select form="po-new-line" name="item_id" defaultValue="" aria-label="Item"><option value="">Not a stock item (describe it)</option>{m.items.map((i) => <option key={i.id} value={i.id} data-codes={i.codes}>{i.part_no} · {i.description}{i.brand ? ` · ${i.brand}` : ""}</option>)}</select>{qi && <QuickAdd spec={qi} target="item_id" label="+ Add new" />}</div>
                <input form="po-new-line" name="description" placeholder="Description (if not an item)" aria-label="Description" style={{ marginTop: 4 }} /><ScanBox select="item_id" label="Scan a part barcode" /></td>
              <td className="small muted">—</td>
              <td className="num"><input form="po-new-line" name="qty" required inputMode="decimal" aria-label="Quantity" style={{ width: 80, minWidth: 60 }} /></td><td />
              {cost && <td className="num"><input form="po-new-line" name="unit_price" required inputMode="decimal" aria-label="Unit price" style={{ width: 100, minWidth: 70 }} /></td>}
              {cost && <td className="num"><input form="po-new-line" name="discount" placeholder="0" inputMode="decimal" aria-label="Discount" style={{ width: 80, minWidth: 60 }} /></td>}
              <td><select form="po-new-line" name="vat_code" defaultValue="SR" aria-label="Tax">{m.taxCodes.map((t) => <option key={t.code} value={t.code}>{t.code}</option>)}</select></td>
              {cost && <td />}{cost && <td />}
              <td><form id="po-new-line" action={poLineAction}><input type="hidden" name="po_id" value={id} /><button className="btn green sm">Add</button></form></td>
            </tr>
          )}</tbody>
          {cost && lines.length > 0 && <tfoot><tr><td colSpan={8}>Total</td><td className="num"><b data-sum="taxable">{fmtAED(po.net_total)}</b></td><td className="num"><b data-sum="vat">{fmtAED(po.vat_total)}</b></td><td className="num"><b data-sum="total">{fmtAED(po.grand_total)}</b></td></tr></tfoot>}
        </table></div>
        {/* One Save for the lines (UAT, 2 Dec): edits in the table are saved here, or with Submit for approval. */}
        <form action={poLineAction} id="po-lines" hidden><input type="hidden" name="po_id" value={id} /><input type="hidden" name="save" value="1" /></form>
        <div className="row" id="po-actions" style={{ marginTop: 12 }}>
          {/* UAT, 3 Dec: one Save. With no approval (the default), it makes the order ready to send and receive. */}
          {["draft", "rejected"].includes(po.status) && lines.length > 0 && can(ctx, "purchasing", "create", b)
            ? <div className="shrink"><button form="po-lines" formAction={poSaveOrderAction} className="btn green">{needsApproval ? "Save and send for approval" : "Save order"}</button></div>
            : editable && lines.some((l) => !D(l.received_qty).gt(0)) && <div className="shrink"><button form="po-lines" className="btn green">Save changes</button></div>}
          {/* Client, 5 Dec: "supplier bill already entered but still it is asking": only while something received is not billed yet. */}
          {["received", "partly_received"].includes(po.status) && D(po.unbilled_qty ?? 0).gt(0) && (can(ctx, "purchasing", "edit", b) || can(ctx, "accounting", "create", b)) &&
            <Link className="btn shrink" href={`/purchasing/bills/new?supplier_id=${po.supplier_id}&po=${encodeURIComponent(po.doc_no)}`}>Enter the supplier&apos;s bill</Link>}
          {/* PO second list, 4 Dec: Pay advance is one of the order's own buttons, not at the bottom of the page. */}
          {canPay && <div className="shrink"><Popup id="po-advance" title={`Advance to ${po.supplier_name} against ${po.doc_no}`} label="Pay advance to supplier" className="btn ghost">
                <form action={poAdvanceAction}>
                  <input type="hidden" name="po_id" value={id} /><input type="hidden" name="idempotency_key" value={crypto.randomUUID()} />
                  <p className="small muted">The advance stays on the supplier&apos;s account against this order. When the supplier&apos;s bill is posted, use it against the bill from the bill&apos;s page. Ledger: Dr Trade payables (supplier), Cr the bank, cheques issued or petty cash.</p>
                  <div className="row">
                    <div className="field"><label>Amount (AED)</label><input name="amount" inputMode="decimal" required defaultValue={cost && po.grand_total ? D(po.grand_total).toFixed(2) : ""} /></div>
                    <div className="field"><label>Method</label><select name="method" data-add="off" data-search="off"><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="cash">Cash (petty cash)</option></select></div>
                    {/* Client, 7 Dec: every ledger under the Bank accounts and Cash-in-hand groups, not only the registered bank accounts. */}
                    <div className="field"><label>Paid from (bank or cash ledger)</label><select name="paid_from" data-add="off">
                      <optgroup label="Bank accounts">{banks.map((x) => <option key={x.id} value={`ba:${x.id}`}>{x.name} · {x.bank_name}</option>)}</optgroup>
                      <optgroup label="Other bank and cash ledgers">{ledgers.filter((l) => !l.bank_account_id).map((l) => <option key={l.id} value={`acct:${l.id}`}>{l.code} · {l.name} ({l.account_group})</option>)}</optgroup>
                    </select></div>
                  </div>
                  <div className="row">
                    <div className="field"><label>Transfer reference</label><input name="reference" /></div>
                    <div className="field"><label>Cheque no.</label><input name="cheque_no" /></div>
                    <div className="field"><label>Cheque date</label><input name="cheque_date" type="date" /></div>
                    <div className="field"><label>Payment date</label><input name="doc_date" type="date" defaultValue={today()} max={today()} title="An earlier date posts the payment on that day" /></div>
                  </div>
                  <button className="btn green">Pay advance</button>
                </form>
              </Popup></div>}
          {!["received", "cancelled", "partly_received"].includes(po.status) && can(ctx, "purchasing", "cancel", b) && <form action={poStepAction} className="shrink"><input type="hidden" name="po_id" value={id} /><ConfirmButton name="step" value="cancel" className="btn ghost red-text" message="Cancel this purchase order?">Cancel order</ConfirmButton></form>}
        </div>
      </div>
      {receivable && (
        <form action={poStepAction} className="card" id="receive"><h2>Goods received</h2><input type="hidden" name="request_key" value={crypto.randomUUID()} />
          <input type="hidden" name="po_id" value={id} />
          {lines.filter((l) => D(l.received_qty).lt(l.qty)).length > 1 && <BulkSet kind="fill" prefix="qty[" testId="bulk-po-receive" title="Good qty received:" buttons={[{ label: "All that is still to come", value: "full" }, { label: "Set all to 0", value: "zero" }]} />}
          <table><thead><tr><th>Item</th><th className="num">Still to come</th><th>Good qty received</th><th>Damaged (not taken)</th>{lines.some((l) => l.category === "tyres") && <th>Tyre DOT (WWYY)</th>}</tr></thead>
            <tbody>{lines.filter((l) => D(l.received_qty).lt(l.qty)).map((l) => (
              <tr key={l.id}><td><ItemLink id={l.item_id} ok={can(ctx, "stock", "view")}>{l.description}</ItemLink><ItemTag t={tagOf(tags, l)} />{isNonStockLine(l) && <div className="small muted">Non-stock: received without a stock movement, then billed</div>}</td><td className="num">{D(l.qty).minus(l.received_qty).toString()}</td>
                <td><input name={`qty[${l.id}]`} defaultValue={D(l.qty).minus(l.received_qty).toString()} data-full={D(l.qty).minus(l.received_qty).toString()} style={{ width: 90, minWidth: 70 }} /></td>
                <td><input name={`damaged[${l.id}]`} placeholder="0" style={{ width: 90, minWidth: 70 }} /></td>
                {lines.some((x) => x.category === "tyres") && <td>{l.category === "tyres" ? <input name={`dot[${l.id}]`} placeholder="e.g. 2426" maxLength={4} style={{ width: 90, minWidth: 70 }} /> : null}</td>}</tr>
            ))}</tbody></table>
          <div className="row" style={{ marginTop: 10 }}><div className="field"><label>Supplier delivery note</label><input name="delivery_note" /></div>
            <div className="field"><label htmlFor="received_date">Date received</label><input id="received_date" name="received_date" type="date" defaultValue={today()} max={today()} title="An earlier date posts the receipt on that day" /></div>
            <div className="shrink"><button className="btn green" name="step" value="receive">Receive into stock</button></div></div>
          <p className="small muted">Parts ordered for a job go to that job first.</p>
        </form>
      )}
      <div className="grid2">
        <div className="card"><h2>Receipts</h2>
          <table><tbody>{grns.map((g) => {
            const gl = grnLines.filter((x) => x.grn_id === g.id && D(x.returnable).gt(0));
            return <tr key={g.id}><td>{g.doc_no} <PdfButton kind="grn" id={g.id} label="PDF" className="btn ghost sm" /></td><td className="small">{g.delivery_note}</td><td className="small">{g.full_name}</td><td className="small muted">{dt(g.received_at)}</td>
              <td>{gl.length > 0 && (can(ctx, "stock", "create", b) || can(ctx, "purchasing", "edit", b)) && <Popup id={`return-${g.id}`} title={`Return to supplier: ${g.doc_no}`} label="Return to supplier" className="btn ghost sm">
                <form action={poStepAction}>
                  <input type="hidden" name="po_id" value={po.id} /><input type="hidden" name="grn_id" value={g.id} />
                  <p className="small muted">Send back parts that are not billed yet. They leave stock now, and the order line opens again for a replacement. For parts already billed, raise a debit note to the supplier.</p>
                  {gl.length > 1 && <BulkSet kind="fill" prefix="rq[" testId="bulk-po-return" title="Quantity to return:" buttons={[{ label: "Return all", value: "full" }, { label: "Clear", value: "clear" }]} />}
                  <table><thead><tr><th>Part</th><th className="num">Can go back</th><th>Quantity to return</th></tr></thead><tbody>
                    {gl.map((x) => <tr key={x.id}><td><ItemLink id={x.item_id} ok={can(ctx, "stock", "view")}>{x.part_no} · {x.description}</ItemLink>{x.brand ? ` · ${x.brand}` : ""}</td><td className="num">{Number(x.returnable)}</td><td><input name={`rq[${x.id}]`} inputMode="decimal" placeholder="0" data-full={String(Number(x.returnable))} style={{ width: 90, minWidth: 70 }} /></td></tr>)}
                  </tbody></table>
                  <div className="row" style={{ marginTop: 8 }}>
                    <div className="field"><label>Reason</label><select name="reason" data-add="list:supplier_return_reason" required defaultValue=""><option value="" disabled>Choose</option>{returnReasons.map((r) => <option key={r.code} value={r.code}>{r.name_en}</option>)}</select></div>
                    <div className="field"><label>Note</label><input name="note" /></div>
                  </div>
                  <ConfirmButton className="btn green" name="step" value="return" message="Take these parts out of stock and send them back to the supplier?">Return the parts</ConfirmButton>
                </form>
              </Popup>}</td></tr>;
          })}</tbody></table>
          {!grns.length && <p className="muted small">Nothing received yet.</p>}
          {returns.length > 0 && <><h3>Returned to the supplier</h3><table><tbody>{returns.map((r) => <tr key={r.id}><td>{r.doc_no} <PdfButton kind="supplier_return" id={r.id} label="PDF" className="btn ghost sm" /></td><td className="small">from {r.grn_no}</td><td className="small">{r.reason_name}{r.note ? `: ${r.note}` : ""}</td><td className="small">{r.full_name}</td><td className="small muted">{dt(r.created_at)}</td></tr>)}</tbody></table></>}
        </div>
        <div className="card"><h2>Approval history</h2>
          <table><tbody>{approvals.map((a) => <tr key={a.id}><td>{label(a.action)}</td><td>{a.step_name ?? ""}</td><td>{a.full_name}</td><td className="small">{a.comment}</td><td className="small muted">{dt(a.at)}</td></tr>)}</tbody></table>
          {!approvals.length && <p className="muted small">Not submitted yet.</p>}
        </div>
      </div>
      <div className="card" id="money"><h2>Bills, payments and advances</h2>
        <div className="grid2">
          <div>
            <h3>Supplier bills</h3>
            {money.bills.length ? <table><thead><tr><th>Bill</th><th>Their invoice</th><th>Status</th><th>Payment</th>{cost && <th className="num">Total</th>}{cost && <th className="num">Open</th>}</tr></thead>
              <tbody>{money.bills.map((x) => {
                const ps = x.status !== "posted" ? null : D(x.paid_amount ?? 0).gte(x.grand_total ?? 0) ? "paid" : D(x.paid_amount ?? 0).gt(0) ? "partly_paid" : "unpaid";
                return <tr key={x.id}><td><Link href={`/purchasing/bills/${x.id}`}>{x.doc_no}</Link></td><td className="small">{x.supplier_invoice_no}</td><td><Status s={x.status} /></td>
                  <td>{ps ? <Status s={ps} text={PAY_STATUS_LABEL[ps]} /> : "—"}</td>{cost && <td className="num"><Money v={x.grand_total} /></td>}{cost && <td className="num"><Money v={x.open} /></td>}</tr>;
              })}</tbody></table> : <p className="small muted">No bill yet. After the goods are received, enter the supplier&apos;s bill; the order then shows Billed.</p>}
          </div>
          <div>
            <h3>Advances paid against this order</h3>
            {money.advances.length ? <table><thead><tr><th>Payment</th><th>Date</th><th>Method</th>{cost && <th className="num">Paid</th>}{cost && <th className="num">Not used yet</th>}</tr></thead>
              <tbody>{money.advances.map((a) => <tr key={a.id}><td>{a.doc_no}{a.cheque_status === "cancelled" && <span className="pill red">cancelled</span>} <PdfButton kind="supplier_payment" id={a.id} label="PDF" className="btn ghost sm" /></td><td className="small">{dt(a.doc_date)}</td><td className="small">{label(a.method)}{a.cheque_no ? ` ${a.cheque_no}` : a.reference ? ` · ${a.reference}` : ""}</td>
                {cost && <td className="num"><Money v={a.amount} /></td>}{cost && <td className="num"><Money v={a.on_account} /></td>}</tr>)}</tbody></table>
              : <p className="small muted">No advance paid.</p>}
            {canPay && <p className="small muted">To pay an advance, use <a href="#po-actions">Pay advance to supplier</a> with the order&apos;s buttons above.</p>}
          </div>
        </div>
      </div>
      {canSee(ctx, "purchase_cost", b) && (
        <div className="card" id="gl"><h2>Ledger effect (GL impact)</h2>
          <p className="small muted">Receiving goods: Dr Inventory, Cr Goods received not invoiced, at the order price before VAT. The supplier&apos;s bill clears it: Dr Goods received not invoiced (and any price difference), Dr VAT input, Cr Trade payables. An advance: Dr Trade payables, Cr the bank.</p>
          {money.journals.length ? <div className="tablewrap"><table><thead><tr><th>Journal</th><th>Date</th><th>For</th><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
            <tbody>{money.journals.flatMap((j) => (j.lines as { code: string; name: string; debit: string; credit: string }[]).map((l, k) => (
              <tr key={`${j.id}-${k}`}>{k === 0 && <td rowSpan={j.lines.length}><Link href={`/accounts/journal/${j.id}`}>{j.doc_no}</Link></td>}{k === 0 && <td rowSpan={j.lines.length} className="small">{dt(j.journal_date)}</td>}
                {k === 0 && <td rowSpan={j.lines.length} className="small">{j.narration}</td>}
                <td>{l.code} · {l.name}</td><td className="num">{Number(l.debit) > 0 && <Money v={l.debit} />}</td><td className="num">{Number(l.credit) > 0 && <Money v={l.credit} />}</td></tr>)))}</tbody></table></div>
            : <p className="small muted">Nothing posted yet. Saving an order posts nothing; the first entry is made when goods are received.</p>}
        </div>
      )}
      <RecordHistory rows={await docHistory(ctx, "purchase_order", id)} />
    </>
  );
}
