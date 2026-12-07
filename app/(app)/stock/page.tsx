import { ScanBox } from "@/components/ScanBox";
import { requireCtx } from "@/lib/session";
import { QuickAdd } from "@/components/QuickAdd";
import { quickSpec } from "@/lib/services/quick-add";
import { stockList } from "@/lib/services/stock";
import { masters } from "@/lib/services/masters";
import { can, canSee, listScope } from "@/lib/access";
import { receiveStockAction } from "@/app/actions";
import { Flash, Money, PageHead } from "@/components/ui";
import { D } from "@/lib/money";
import { StockTabs } from "@/components/StockTabs";
import { KeepSearch } from "@/components/KeepSearch";
import { Link } from "@/components/ui";
import { StockUploadButton, StockUploadReview } from "@/components/StockUpload";
import { uploadBranches, recentStockUploads, getStockUpload } from "@/lib/services/stock-upload";

export default async function Stock({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const rows = await stockList(listScope(ctx), sp.q ?? "");
  const m = await masters(ctx);
  const qi = await quickSpec(ctx, "items");
  const cost = canSee(ctx, "purchase_cost");
  // Client, 7 Dec: bulk stock upload with a template, for whoever may load stock.
  const mayLoad = can(ctx, "stock", "create");
  const upBranches = mayLoad ? await uploadBranches(ctx) : [];
  const upload = mayLoad && sp.upload ? await getStockUpload(ctx, sp.upload) : null;
  return (
    <>
      <PageHead title="Stock by branch" sub="Quantities at every branch are visible to all branches; cost and value only for your own branches with cost access." />
      <StockTabs at="/stock" />
      <Flash sp={sp} />
      {mayLoad && upBranches.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginBottom: 8 }}>
          {upload && <StockUploadReview u={upload} mayPost={upload.created_by === ctx.userId || can(ctx, "stock", "approve")} />}
          <StockUploadButton branches={upBranches} current={ctx.currentBranchId} recent={await recentStockUploads(ctx)} />
        </div>
      )}
      {can(ctx, "stock", "create") && (
        <details className="card"><summary><b>Opening stock or a receipt without a purchase order</b></summary>
          <form action={receiveStockAction} className="row">
            <div className="field"><label>Scan</label><ScanBox /></div>
            <div className="field"><label>Item</label><div className="picker"><select name="item_id">{m.items.map((i) => <option key={i.id} value={i.id} data-codes={i.codes}>{i.part_no} · {i.description}{i.brand ? ` · ${i.brand}` : ""}</option>)}</select>{qi && <QuickAdd spec={qi} target="item_id" label="+ New part" />}</div></div>
            <div className="field"><label>Quantity</label><input name="qty" required /></div>
            <div className="field"><label>Unit cost (AED)</label><input name="unit_cost" required /></div>
            <div className="field"><label>Type</label><select name="kind"><option value="receipt">Receipt (before supplier bill)</option><option value="opening">Opening stock</option></select></div>
            <div className="field"><label>Reference</label><input name="ref" placeholder="GRN / delivery note" /></div>
            <div className="shrink"><button className="btn">Receive</button></div>
          </form>
          <p className="small muted">Received quantity goes first to jobs waiting for this part. Normal buying goes through Purchasing (order, goods received, supplier bill).</p>
        </details>
      )}
      <div className="card">
        <form className="row" style={{ marginBottom: 10 }}><div className="field"><label htmlFor="q">Search parts</label><input id="q" name="q" defaultValue={sp.q} placeholder="Part no., barcode, OEM no., description or vehicle" /></div><button className="btn ghost shrink">Filter</button>{sp.q && <a className="btn ghost shrink" href="/stock?q=">Show all</a>}<KeepSearch name="stock" path="/stock" /></form>
        <table>
          <thead><tr><th>Part</th><th>Branch</th><th className="num">On hand</th><th className="num" title="Everything booked: set aside for approved job cards and for approved transfer orders to other branches, not dispatched yet">Committed</th><th className="num">Free</th><th className="num" title="Ordered from suppliers on saved purchase orders, not received yet">On order</th><th className="num" title="Needed for approved quotations (job cards) and confirmed sales orders, but not in stock at this branch">Back ordered</th><th className="num" title="Dispatched to this branch on a transfer order from another branch, not received yet (short or damaged quantities stay here until found)">In transit</th>{cost && <th className="num">Avg cost</th>}{cost && <th className="num">Value</th>}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.item_id + r.branch_code}><td><Link href={`/stock/ledger?item=${r.item_id}&branch=${r.branch_id}`}>{r.part_no}</Link><div className="small muted">{r.description}</div><Link className="small" href={`/stock/items/${r.item_id}`}>Item profile</Link></td><td>{r.branch_code}</td>
              <td className="num">{D(r.on_hand).toString()}</td><td className="num" title={D(r.reserved).gt(0) ? `Job cards ${D(r.committed).toString()} · Transfer orders ${D(r.reserved).toString()}` : undefined}>{D(r.committed).plus(r.reserved).toString()}</td><td className="num"><b>{D(r.free).toString()}</b></td><td className="num">{D(r.on_order ?? 0).toString()}</td><td className="num">{D(r.back_ordered ?? 0).gt(0) ? <b style={{ color: "var(--warn, #b45309)" }}>{D(r.back_ordered).toString()}</b> : "0"}</td>
              <td className="num">{D(r.in_transit ?? 0).gt(0) ? <Link href={`/stock/items/${r.item_id}#in-transit`} title="See the transfer orders on the way"><b>{D(r.in_transit).toString()}</b></Link> : "0"}</td>
              {cost && <td className="num">{"avg_cost" in r ? <Money v={r.avg_cost} /> : <span className="muted">—</span>}</td>}
              {cost && <td className="num">{"stock_value" in r ? <Money v={r.stock_value} /> : <span className="muted">—</span>}</td>}</tr>
          ))}</tbody>
        </table>
      </div>
    </>
  );
}
