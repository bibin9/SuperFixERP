import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/session";
import { dashboard, myDay, procurementCounts } from "@/lib/services/home";
import { Icon } from "@/components/Icon";
import { custName, CustLink } from "@/components/ui";
import { whatsappAction } from "@/app/actions";
import { canSee, roleAt, can, canAnywhere } from "@/lib/access";
import { Link, Money, Status, dt, PageHead } from "@/components/ui";
import { STATUS_LABEL } from "@/lib/services/jobs";
import { homeBoards } from "@/lib/services/workshop";

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const custOk = can(ctx, "customers", "view");
  // Owner and branch manager start on the owner dashboard; Home stays one click away (?home=1).
  // UAT, 3 Dec: nobody is sent to the owner dashboard any more; Home is the clean page with the shortcuts.
  // UAT, 2 Dec: a branch user starts on a clean page with three shortcuts, nothing else.
  // UAT, 3 Dec: the same clean page for everyone who works the front desk, Admin included. The old "Needs you
  // now" lists are on Workshop, Today's work (/?view=today).
  const any = (m: Parameters<typeof canAnywhere>[1], a: Parameters<typeof canAnywhere>[2] = "view") => canAnywhere(ctx, m, a);
  const tiles = {
    myJobs: roleAt(ctx, ctx.currentBranchId)?.roleCode === "technician" || roleAt(ctx, null)?.roleCode === "technician",
    enquiry: any("customers"), quotation: any("customers") || any("jobs"), jobs: any("jobs") || any("workshop"),
    quick: any("invoices", "create") && any("jobs", "create"),
  };
  // UAT, 3 Dec: a technician opens straight on My jobs.
  if (tiles.myJobs && !sp.scope && !sp.view) redirect("/my-jobs");
  // UAT, 3 Dec: Procurement Home shows the store and buying work, each tile with its count.
  const storeRole = ["procurement", "purchasing", "stock_keeper"];
  const store = (storeRole.includes(roleAt(ctx, ctx.currentBranchId)?.roleCode ?? "") || storeRole.includes(roleAt(ctx, null)?.roleCode ?? "")) && (any("stock") || any("purchasing"));
  // 5 Dec: the workshop board of the current branch sits under the Home tiles for anyone who may see it.
  if (store && !sp.scope && !sp.view) return <><ProcurementHome name={ctx.fullName.split(" ")[0]} n={await procurementCounts(ctx)} stock={any("stock")} buy={any("purchasing")} /><HomeBoard w={await homeBoards(ctx)} /></>;
  if (Object.values(tiles).some(Boolean) && !sp.scope && !sp.view) return <><BranchHome name={ctx.fullName.split(" ")[0]} t={tiles} /><HomeBoard w={await homeBoards(ctx)} /></>;
  const scope = ctx.allBranches && ctx.viewAll !== false && sp.scope !== "current" ? "all" : "current";
  const [d, m] = await Promise.all([dashboard(ctx, scope), myDay(ctx, scope)]);
  const front = can(ctx, "customers", "view") || can(ctx, "jobs", "view");
  const things = m.callBack.length + m.waiting.length + m.toCreate.length + m.ready.length + m.late.length;
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Dubai" }).format(new Date()));
  const hello = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const role = roleAt(ctx, null);
  const total = d.byStatus.reduce((s, r) => s + Number(r.n), 0);
  return (
    <>
      <PageHead title={front ? "Today's work" : `${hello}, ${ctx.fullName.split(" ")[0]}`} sub={front ? `${scope === "all" ? "All branches" : "Your branch"} · ${things} thing${things === 1 ? "" : "s"} need you today. Start from the top.` : `${role?.roleName} · ${scope === "all" ? "all branches" : "current branch"}`}>
        {ctx.allBranches && <Link className="btn ghost sm" href={scope === "all" ? "/?view=today&scope=current" : "/?view=today&scope=all"}>{scope === "all" ? "Current branch only" : "All branches"}</Link>}
        {!front && can(ctx, "customers", "create") && <Link className="btn" href="/enquiries/new">New enquiry</Link>}
      </PageHead>
      {front && <>
        {/* The search bar at the top finds customers and cars; "Customer is asking" starts an enquiry (UAT, 2 Dec: no repeats). */}
        {can(ctx, "customers", "create") && (
          <div className="quick">
            <Link href="/enquiries/new" className="card qa"><span className="qi red"><Icon name="chat" /></span><b>Customer is asking</b><span>A call, WhatsApp or walk-in question. Save it so nobody forgets to reply.</span></Link>
            <Link href="/enquiries/new?arrived=1" className="card qa"><span className="qi blue"><Icon name="car" /></span><b>A car has arrived</b><span>Customer, vehicle and check-in, then the quotation and the job card.</span></Link>
            <Link href="/bookings" className="card qa"><span className="qi teal"><Icon name="cal" /></span><b>Book a time</b><span>See free bays and give the customer a slot.</span></Link>
            {can(ctx, "invoices", "view") && <Link href="/invoices" className="card qa"><span className="qi green"><Icon name="cash" /></span><b>Take payment</b><span>Collect money and hand over the car.</span></Link>}
          </div>
        )}
        <div className="needs-head"><h2>Needs you now</h2><span className="muted small">Each line has one button: the next thing to do</span></div>
        <div className="grid2 needs">
          {can(ctx, "customers", "view") && <Panel icon="phone" tone="red" title="Reply or call back" n={m.callBack.length} empty="No follow-ups due today.">
            {m.callBack.map((e) => <Row key={e.id} title={e.customer_id ? <CustLink id={e.cust_id} ok={custOk}>{custName(e)}</CustLink> : e.contact_name ?? e.doc_no} tag={e.customer_type === "company" ? "Company" : undefined}
              sub={<>{e.service_asked} · follow up <span style={e.overdue ? { color: "var(--late)" } : undefined}>{dt(e.follow_up_at)}</span></>}>
              <Link className="btn sm" href={`/enquiries/${e.id}`}>Open</Link></Row>)}
          </Panel>}
          {can(ctx, "customers", "view") && <Panel icon="chat" tone="violet" title="Waiting for customer OK" n={m.waiting.length} empty="No quotations waiting.">
            {m.waiting.map((q) => <Row key={q.id} title={<><Link className="plink" href={q.job_id && q.job_no ? `/jobs/${q.job_id}` : `/quotations/${q.id}`}>{q.job_no ?? q.doc_no}</Link> · <CustLink id={q.cust_id} ok={custOk}>{custName(q)}</CustLink></>} sub={<>{q.make} {q.model} {q.model_year ?? ""} · quotation sent {dt(q.sent_at)}, no answer yet</>}>
              <Link className="btn sm" href={q.job_id ? `/jobs/${q.job_id}` : `/enquiries/${q.enquiry_id}`}>Open</Link></Row>)}
          </Panel>}
          {m.toCreate.length > 0 && <Panel icon="job" tone="blue" title="Approved, create the job card" n={m.toCreate.length} empty="">
            {m.toCreate.map((e) => <Row key={e.id} title={<><Link className="plink" href={`/enquiries/${e.id}`}>{e.doc_no}</Link> · <CustLink id={e.cust_id} ok={custOk}>{custName(e)}</CustLink></>} sub={<>{e.make} {e.model} · {e.service_asked}</>}>
              <Link className="btn sm" href={`/enquiries/${e.id}`}>Create job card</Link></Row>)}
          </Panel>}
          {can(ctx, "jobs", "view") && <Panel icon="check" tone="green" title="Ready for the customer" n={m.ready.length} empty="No cars waiting for collection.">
            {m.ready.map((j) => <Row key={j.id} title={<><Link className="plink" href={`/jobs/${j.id}`}>{j.doc_no}</Link> · <CustLink id={j.cust_id} ok={custOk}>{custName(j)}</CustLink></>} sub={<>{j.make} {j.model} {j.model_year ?? ""} · {j.invoiced ? "invoiced, hand over the car" : "tell the customer and make the invoice"}</>}>
              {can(ctx, "jobs", "edit") && <form action={whatsappAction}><input type="hidden" name="job_id" value={j.id} /><input type="hidden" name="event" value="car_ready" /><input type="hidden" name="$back" value={`/jobs/${j.id}`} /><button className="btn sm ghost">Car ready</button></form>}
              <Link className="btn sm" href={j.invoiced ? `/jobs/${j.id}` : `/jobs/${j.id}/invoice`}>{j.invoiced ? "Deliver" : "Invoice"}</Link></Row>)}
          </Panel>}
          {can(ctx, "jobs", "view") && <Panel icon="alert" tone="red" title="Running late, tell the customer" n={m.late.length} empty="Nothing late.">
            {m.late.map((j) => <Row key={j.id} title={<><Link className="plink" href={`/jobs/${j.id}`}>{j.doc_no}</Link> · <CustLink id={j.cust_id} ok={custOk}>{custName(j)}</CustLink></>} sub={<>Promised {dt(j.promised_at)} · <Status s={j.status} /></>}>
              <Link className="btn sm" href={`/jobs/${j.id}#newtime`}>Send new time</Link></Row>)}
          </Panel>}
        </div>
        <h2 style={{ margin: "22px 0 12px" }}>Today at a glance</h2>
      </>}
      <div className="grid4">
        <div className="kpi"><div className="v">{total}</div><div className="l">Cars on site</div></div>
        <div className="kpi"><div className="v" style={{ color: d.late.length ? "var(--late)" : undefined }}>{d.late.length}</div><div className="l">Late jobs</div></div>
        <div className="kpi"><div className="v">{d.enq.open}</div><div className="l">Enquiries to quote ({d.enq.overdue} past follow-up)</div></div>
        <div className="kpi"><div className="v">{canSee(ctx, "selling_price") ? <Money v={d.sales.net} /> : "—"}</div><div className="l">Sales today, AED (net of VAT)</div></div>
      </div>
      {/* The front office sees quotations waiting and late jobs under "Needs you now"; this summary is for everyone else. */}
      {!front && <div className="grid2" style={{ marginTop: 16 }}>
        <div className="card">
          <h2>Quotations</h2>
          <table><tbody>
            <tr><td><Link href="/enquiries?status=quoted">Sent, waiting for the customer</Link></td><td className="num">{d.enq.quoted}</td></tr>
          </tbody></table>
        </div>
      </div>}
      <div className="grid2" style={{ marginTop: 16 }}>
        <div className="card">
          <h2>Jobs by status</h2>
          <table><tbody>
            {d.byStatus.map((r) => <tr key={r.status}><td><Link href={`/jobs?status=${r.status}`}>{STATUS_LABEL[r.status] ?? r.status}</Link></td><td className="num">{r.n}</td></tr>)}
            {!d.byStatus.length && <tr><td className="muted">No open jobs.</td></tr>}
          </tbody></table>
        </div>
        {!front && <div className="card">
          <h2>Late jobs</h2>
          <table><tbody>
            {d.late.map((j) => <tr key={j.id}><td><Link href={`/jobs/${j.id}`}>{j.doc_no}</Link></td><td><Status s={j.status} /></td><td className="small muted">promised {dt(j.promised_at)}</td></tr>)}
            {!d.late.length && <tr><td className="muted">Nothing late.</td></tr>}
          </tbody></table>
        </div>}
      </div>
    </>
  );
}

function Panel({ icon, tone, title, n, empty, children }: { icon: string; tone: string; title: string; n: number; empty: string; children: React.ReactNode }) {
  return (
    <div className="card npanel">
      <div className="np-head"><span className={`qi sm ${tone}`}><Icon name={icon} size={18} /></span><b>{title}</b><span className={`np-n ${n ? tone : ""}`}>{n}</span></div>
      {n ? children : <p className="muted small np-empty">{empty}</p>}
    </div>
  );
}

function Row({ title, sub, tag, children }: { title: React.ReactNode; sub: React.ReactNode; tag?: string; children: React.ReactNode }) {
  return (
    <div className="np-row">
      <div className="np-txt"><b>{title}</b>{tag && <span className="pill blue">{tag}</span>}<div className="muted small">{sub}</div></div>
      <div className="np-act">{children}</div>
    </div>
  );
}

function BranchHome({ name, t }: { name: string; t: { myJobs: boolean; enquiry: boolean; quotation: boolean; jobs: boolean; quick: boolean } }) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Dubai" }).format(new Date()));
  const hello = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return (
    <>
      <PageHead title={`${hello}, ${name}`} />
      <div className="quick home-tiles">
        {t.myJobs && <Link href="/my-jobs" className="card qa"><span className="qi teal"><Icon name="job" /></span><b>My jobs</b><span>Clock in, report extra work, ask for parts</span></Link>}
        {t.enquiry && <Link href="/enquiries" className="card qa"><span className="qi red"><Icon name="chat" /></span><b>Enquiry</b><span>Calls, WhatsApp and walk-ins</span></Link>}
        {t.quotation && <Link href="/quotations" className="card qa"><span className="qi blue"><Icon name="doc" /></span><b>Quotation</b><span>Prepare, send and record the answer</span></Link>}
        {t.jobs && <Link href="/jobs" className="card qa"><span className="qi green"><Icon name="job" /></span><b>Job cards</b><span>Cars in the workshop</span></Link>}
        {t.quick && <Link href="/billing/quick" className="card qa"><span className="qi violet"><Icon name="cash" /></span><b>Quick job</b><span>Small job billed on the spot</span></Link>}
      </div>
    </>
  );
}

function ProcurementHome({ name, n, stock, buy }: { name: string; n: { parts: number; orders: number; receive: number; low: number }; stock: boolean; buy: boolean }) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Dubai" }).format(new Date()));
  const hello = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const Cnt = ({ v }: { v: number }) => <i className={`np-n ${v ? "red" : ""}`} style={{ marginLeft: 8, fontStyle: "normal" }}>{v}</i>;
  return (
    <>
      <PageHead title={`${hello}, ${name}`} sub="Parts for the workshop, purchase orders and stock at your branch." />
      <div className="quick home-tiles">
        {stock && <Link href="/stock/queue" className="card qa"><span className="qi red"><Icon name="job" /></span><b>Parts needed <Cnt v={n.parts} /></b><span>Requests from technicians and approved parts to issue</span></Link>}
        {buy && <Link href="/purchasing" className="card qa"><span className="qi blue"><Icon name="doc" /></span><b>Purchase orders <Cnt v={n.orders} /></b><span>Open orders: draft, waiting for approval or sent</span></Link>}
        {buy && <Link href="/purchasing?status=approved" className="card qa"><span className="qi green"><Icon name="car" /></span><b>Receive goods <Cnt v={n.receive} /></b><span>Orders waiting for delivery: record what arrived</span></Link>}
        {stock && <Link href="/stock/reorder" className="card qa"><span className="qi violet"><Icon name="alert" /></span><b>Low stock <Cnt v={n.low} /></b><span>Parts at or below the reorder level: replenish them</span></Link>}
      </div>
    </>
  );
}

/**
 * Client, 7 Dec: "Workshop button only required in home screen, no need to show full workshop board".
 * Home shows one Workshop button (with how many cars are in) for anyone who may see the board; the board itself is on Workshop.
 */
function HomeBoard({ w }: { w: Awaited<ReturnType<typeof homeBoards>> }) {
  if (!w) return null;
  const cars = w.boards.reduce((n, b) => n + b.jobs.length, 0);
  return (
    <div className="quick home-tiles" data-testid="home-workshop" style={{ marginTop: 12 }}>
      <Link href="/workshop" className="card qa"><span className="qi green"><Icon name="car" /></span><b>Workshop</b><span>{cars ? `${cars} car${cars === 1 ? "" : "s"} in the workshop${w.all ? " at all branches" : ""}` : "No cars in the workshop"} · open the workshop board</span></Link>
    </div>
  );
}
