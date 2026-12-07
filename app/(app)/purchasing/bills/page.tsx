import { OlderRows } from "@/components/OlderRows";
import { ServerDates } from "@/components/ServerDates";
import { listDates } from "@/lib/list-dates";
import { QuickAdd } from "@/components/QuickAdd";
import { quickSpec } from "@/lib/services/quick-add";
import { offsetOf } from "@/lib/paging";
import { requireCtx } from "@/lib/session";
import { listBills, PAY_STATUS_LABEL } from "@/lib/services/purchasing";
import { masters } from "@/lib/services/masters";
import { can, listScope, suppOk } from "@/lib/access";
import { Flash, Link, Money, PageHead, Status, d, SuppLink } from "@/components/ui";
import { PurchTabs } from "@/components/PurchTabs";

export default async function Bills({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const [rows, m] = await Promise.all([listBills(listScope(ctx), offsetOf(sp), listDates(sp)), masters(ctx)]);
  const qs = await quickSpec(ctx, "suppliers");
  const here = ctx.currentBranchId;
  const canEnter = !!here && (can(ctx, "purchasing", "edit", here) || can(ctx, "accounting", "create", here));
  return (
    <>
      <PageHead title="Supplier bills" sub="Each bill line is matched to the order price and the received quantity. A mismatch goes to the accountant; a bill cannot be paid until it is posted." />
      <PurchTabs at="/purchasing/bills" />
      <Flash sp={sp} />
      {canEnter && (
        <form action="/purchasing/bills/new" className="card row"><div className="field"><label>Enter a bill from</label><div className="picker"><select name="supplier_id" required>{m.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name_en}</option>)}</select>{qs && <QuickAdd spec={qs} target="supplier_id" label="+ New supplier" />}</div></div>
          <div className="shrink"><button className="btn">Next</button></div></form>
      )}
      {!rows.length && !sp.page && !sp.from && !sp.to ? <div className="card empty-state"><b>No supplier bills yet.</b><p className="muted small">When a supplier's invoice arrives, choose the supplier above and press Next. Each line is matched to the order price and what was received.</p></div> : <>
      <div className="card">
        <table>
          <thead><tr><th>Bill</th><th>Supplier</th><th>Their invoice</th><th>Date</th><th>Match</th><th>Status</th><th>Payment</th><th className="num">Total</th><th>Due</th></tr></thead>
          <tbody>{rows.map((b) => (
            <tr key={b.id}><td><Link href={`/purchasing/bills/${b.id}`}>{b.doc_no}</Link><div className="small muted">{b.branch_code}</div></td><td><SuppLink id={b.supplier_id} ok={suppOk(ctx)}>{b.supplier_name}</SuppLink></td><td>{b.supplier_invoice_no}</td><td className="small">{b.invoice_date ? d(String(b.invoice_date).slice(0, 10)) : ""}</td>
              <td><Status s={b.match_status} /></td><td><Status s={b.status} /></td><td>{b.pay_status ? <Status s={b.pay_status} text={PAY_STATUS_LABEL[b.pay_status]} /> : <span className="muted small">—</span>}</td><td className="num">{"grand_total" in b ? <Money v={b.grand_total} /> : <span className="muted">hidden</span>}</td>
              <td className="small">{b.due_date ? d(new Date(b.due_date).toISOString().slice(0, 10)) : ""}</td></tr>
          ))}{!rows.length && <tr><td colSpan={9} className="muted">No supplier bills yet.</td></tr>}</tbody>
        </table>
      </div>
      <OlderRows rows={rows} base="/purchasing/bills" sp={sp} />
      <ServerDates col="Date" />
      </>}
    </>
  );
}
