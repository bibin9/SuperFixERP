import { GlobalSearch } from "@/components/GlobalSearch";
import Link from "next/link";
import { requireCtx } from "@/lib/session";
import { canAnywhere, roleAt } from "@/lib/access";
import { shellData, alertsFor } from "@/lib/services/home";
import { Bell } from "@/components/Bell";
import { FindFeature, type Feature } from "@/components/FindFeature";
import { TOPICS, accessChecker, topicText } from "@/lib/help";
import { seesPayroll } from "@/lib/services/payroll";
import { visibleReports, canOpenReport } from "@/lib/services/reports";
import { menuReports, unreadInbox } from "@/lib/services/report-saved";
import { logoutAction, switchBranchAction } from "@/app/actions";
import { AutoSubmitSelect } from "@/components/AutoSubmit";
import { SideNav, type NavGroup } from "@/components/SideNav";
import { TopNav, PoweredBy } from "@/components/TopNav";
import { PhoneTables } from "@/components/PhoneTables";
import { ListPager } from "@/components/ListPager";
import { ListTools } from "@/components/ListTools";
import { RecentSearch } from "@/components/RecentSearch";
import { FileSizeGuard } from "@/components/FileSizeGuard";
import { HelpTour } from "@/components/HelpTour";
import { Icon } from "@/components/Icon";
import { PHONE_TABLES_INLINE } from "@/lib/phone-tables";
import { FormErrors } from "@/components/FormErrors";
import { FieldRules } from "@/components/FieldRules";
import { AutoLabels } from "@/components/AutoLabels";
import { AddNewEverywhere } from "@/components/AddNewEverywhere";
import { SearchSelects } from "@/components/SearchSelects";
import { ScrollTopAfterSave } from "@/components/ScrollTopAfterSave";
import { quickKinds } from "@/lib/services/quick-add";
import { Suspense } from "react";
import { KeepPlace } from "@/components/KeepPlace";
import { LiveTotals } from "@/components/LiveTotals";
import { cookies } from "next/headers";
import { ThemeToggle } from "@/components/ThemeToggle";
import { getStyle, modeFrom, myMenuLayout } from "@/lib/services/style";
import { MenuChoice } from "@/components/MenuChoice";
import { BackBar } from "@/components/BackBar";
import { RecentDocs } from "@/components/RecentDocs";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const style = await getStyle();
  const theme = modeFrom((await cookies()).get("theme")?.value, style);
  const { branches, pending, lowStock, lateJobs, keyDrops, pageSize } = await shellData(ctx);
  const curCode = branches.find((b: { id: string; code: string }) => b.id === ctx.currentBranchId)?.code ?? "";
  const role = roleAt(ctx, ctx.currentBranchId);
  const can = (s: Parameters<typeof canAnywhere>[1], a: Parameters<typeof canAnywhere>[2] = "view") => canAnywhere(ctx, s, a);
  const seesReports = visibleReports(ctx).length > 0;
  const seesOwner = canOpenReport(ctx, { module: "jobs" });
  const savedMenu = seesReports ? await menuReports(ctx) : [];
  const unread = seesReports ? await unreadInbox(ctx) : 0;
  // Seven groups (UAT, 2 Dec): the enquiry → quotation → job → invoice flow in one; Help is under the user's name.
  const menu: [string, [string, string, boolean, number?, string?][]][] = [
    ["Workshop", [
      ["/", "Home", true],
      ["/my-jobs", "My jobs", role?.roleCode === "technician"],
      ["/enquiries", "Enquiries", can("customers")],
      ["/quotations", "Quotations", can("customers") || can("jobs")],
      ["/jobs", "Job cards", can("jobs") || can("workshop")],
      ["/billing/quick", "Quick job", can("invoices", "create") && can("jobs", "create")],
      ["/invoices", "Invoices", can("invoices")],
      ["/bookings", "Booking calendar", can("customers")],
      ["/customers", "Customers & vehicles", can("customers")],
      ["/approvals", "Approvals", can("approvals"), pending],
      // UAT, 3 Dec: the screens used every day first; the rest under a heading of their own.
      ["--more", "More workshop screens", true],
      ["/?view=today", "Today's work", can("customers") || can("jobs")],
      ["/owner", "Owner dashboard", seesOwner],
      ["/workshop/keys", "Key drop", !!ctx.currentBranchId && can("customers"), keyDrops || undefined],
      ["/workshop", "Workshop board", can("workshop"), undefined, lateJobs ? `${lateJobs} late` : undefined],
      ["/workshop/time", "Technician time", can("workshop")],
      ["/workshop/tablets", "Bay tablets", !!ctx.currentBranchId && canAnywhere(ctx, "workshop", "edit")],
      ["/workshop/runs", "Pickup & recovery", can("jobs") || can("customers") || can("workshop")],
      ["/billing/counter-sale", "Counter sale", can("invoices", "create")],
      ["/billing/trade", "Trade orders", can("invoices")],
      ["/billing/advances", "Advances", can("invoices")],
      ["/billing/cheques", "Cheques", can("invoices")],
      ["/billing/credit-notes", "Credit notes", can("invoices")],
      ["/billing/cash", "Cash closing", can("invoices")],
      ["/feedback", "Customer feedback", can("jobs")],
      ["/complaints", "Complaints", can("jobs")],
    ]],
    ["Stock & purchase", [
      ["/stock", "Stock by branch", can("stock")],
      ["/stock/planning", "Parts planning", can("stock")],
      ["/stock/reorder", "Low stock", can("stock"), lowStock],
      ["/stock/queue", "Store queue", can("stock")],
      ["/stock/transfers", "Transfer orders", can("stock")],
      ["/stock/tyres", "Tyres and batteries", can("stock")],
      ["/stock/adjustments", "Stock adjustments", can("stock")],
      ["/purchasing", "Purchase orders", can("purchasing")],
      ["/purchasing/direct", "Buy for a job", can("purchasing")],
      ["/purchasing/bills", "Supplier bills", can("purchasing") || can("accounting")],
      ["/purchasing/petty-cash", "Petty cash", can("purchasing") || can("accounting")],
    ]],
    ["Accounting", [
      ["/accounts", "Financial statements", can("accounting")],
      ["/accounts/ledger", "Ledgers and vouchers", can("accounting")],
      // Client, 4 Dec: the Chart of accounts (a master form under Settings, Masters) is here too, and so in Find a feature.
      // Second round: it opens on its own screen in Accounting (same list and forms), not in Settings.
      ["/accounts/chart", "Chart of accounts", can("settings")],
      ["/accounts/receivables", "Receivables", can("accounting")],
      ["/accounts/payables", "Payables and payments", can("accounting")],
      ["/accounts/bank", "Bank & reconciliation", can("accounting")],
      ["/accounts/vat", "VAT return", can("accounting")],
      ["/accounts/periods", "Month end", can("accounting")],
    ]],
    ["HR", [
      ["/me", "My HR", can("hr")], // everyone else has it under their name at the top
      ["/hr", "HR dashboard", can("hr")],
      ["/hr/employees", "Employees", can("hr")],
      ["/hr/attendance", "Attendance & roster", can("hr")],
      ["/hr/leave", "Leave and overtime", can("hr")],
      ["/hr/letters", "Letters", can("hr")],
      ["/hr/recruitment", "Recruitment", can("hr")],
      ["/payroll", "Payroll runs", seesPayroll(ctx)],
      ["/payroll/revisions", "Salary updates", seesPayroll(ctx)],
      ["/payroll/loans", "Advances and loans", seesPayroll(ctx)],
      ["/payroll/settlements", "Final settlements", seesPayroll(ctx)],
    ]],
    ["Reports", [
      ["/reports", "Reports dashboard", seesReports],
      ["/reports/all", "All reports", seesReports],
      ...savedMenu.map((r): [string, string, boolean] => [`/reports/saved/${r.id}`, r.name, true]),
      ["/reports/builder", "Report builder", seesReports],
      ["/reports/inbox", "Report inbox", seesReports, unread],
      ["/reports/archive", "Archive", seesReports],
    ]],
    ["Settings", [
      ["/admin/masters", "Masters", can("settings") || can("hr")],
      ["/admin/branches", "Branches", can("admin")],
      ["/admin/users", "Users & access", can("admin")],
      ["/admin/roles", "Roles & permissions", can("admin")],
      ["/admin/workflows", "Approval workflows", can("settings")],
      ["/admin/numbering", "Document numbering", can("settings")],
      ["/admin/settings", "Settings", can("settings")],
      ["/admin/style", "Look and night mode", can("settings")],
      ["/admin/audit", "Audit log", can("audit")],
    ]],
  ];
  const groups: NavGroup[] = menu
    .map(([label, items]) => ({ key: label.toLowerCase().replace(/[^a-z]+/g, "-"), label, items: items.filter((i) => i[2]).map(([href, l, , badge, badgeText]) => ({ href, label: l, badge, badgeText })) }))
    // A heading with no screens after it is dropped.
    .map((g) => ({ ...g, items: g.items.filter((it, k, all) => !it.href.startsWith("--") || (k + 1 < all.length && !all[k + 1].href.startsWith("--") && k > 0)) }))
    .filter((g) => g.items.length)
    // A quick-PIN session on a bay tablet shows only My jobs.
    .map((g) => ctx.pinOnly ? { ...g, items: g.items.filter((i) => i.href === "/my-jobs") } : g)
    .filter((g) => g.items.length);
  const alerts = ctx.pinOnly ? [] : await alertsFor(ctx);
  // Screens that are in the menu (for anyone): they show no Back button; every screen below them does.
  const menuPaths = [...new Set(menu.flatMap(([, items]) => items.map((i) => i[0].split(/[?#]/)[0])).filter((h) => h && !h.startsWith("--")))];
  // "Find a feature": every screen in this person's menu, then every guide page they can use.
  const sees = accessChecker(ctx);
  const features: Feature[] = [
    ...groups.flatMap((g) => g.items.filter((i) => !i.href.startsWith("--")).map((i): Feature => ({ k: "Screen", t: i.label, d: g.label, href: i.href, text: `${g.label} ${i.label}` }))),
    ...TOPICS.filter(sees).map((t): Feature => ({ k: "How to", t: t.title, d: t.summary, href: `/help/${t.slug}`, text: `${t.title} ${t.summary} ${t.who} ${t.parts.map((p) => p.h).join(" ")} ${topicText(t).slice(0, 500)}` })),
  ];
  // The person's own choice wins; otherwise the company default from the Look page (top unless changed).
  const myMenu = ctx.pinOnly ? null : await myMenuLayout(ctx);
  const menuLayout = myMenu ?? style.menu_layout;
  if (menuLayout === "top") {
    // Top menu (the default): the name, the company logo and the menu sections in one bar, the usual search bar under it.
    return (
      <div className="app app-top">
        <div className="topwrap">
          <div className="tbar">
            <input type="checkbox" id="navtoggle" className="navtoggle" aria-hidden />
            {/* The company logo leads the bar; PROfix shows once, as "Powered by PROfix". */}
            <div className="brand brand-co"><div className="client">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={style.logo || "/sflogo.png"} alt="Company logo" width={74} height={40} style={{ objectFit: "contain" }} /><span><b>Superfix</b>{branches.length} branch{branches.length === 1 ? "" : "es"}</span></div>
              <label htmlFor="navtoggle" className="menubtn" aria-label="Open or close the menu"><span className="mb-open">☰ Menu</span><span className="mb-close">✕ Close</span></label></div>
            {/* Client, 4 Dec: Home is a button of its own in the bar, outside the menu sections. */}
            {!ctx.pinOnly && <Link href="/" className="homebtn" aria-label="Home"><Icon name="home" size={16} /><span>Home</span></Link>}
            <TopNav groups={groups} />
            <div className="tbar-end"><PoweredBy dark /></div>
          </div>
          <header className="top">
            <GlobalSearch placeholder="Search anything: name, mobile, plate, VIN, enquiry, quotation, job card, invoice, part no.">
              <Icon name="search" size={18} className="sicon" />
            </GlobalSearch>
            {branches.length > 1 ? (
              <form action={switchBranchAction}>
                <input type="hidden" name="$back" value="/" />
                <AutoSubmitSelect name="branch_id" defaultValue={ctx.allBranches && ctx.viewAll ? "all" : ctx.currentBranchId ?? ""} aria-label="Branch" style={{ minWidth: 190 }}
                title={ctx.allBranches && ctx.viewAll ? `Lists show every branch. New documents go to ${curCode}.` : undefined}>
                  {ctx.allBranches && <option value="all">All branches (new in {curCode})</option>}{branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name_en}</option>)}
                </AutoSubmitSelect>
              </form>
            ) : (
              <span className="pill">{branches[0]?.code} · {branches[0]?.name_en}</span>
            )}
            {!ctx.pinOnly && <><RecentDocs user={ctx.userId} /><FindFeature items={features} />
            <HelpTour allowed={TOPICS.filter(sees).map((t) => t.slug)} />
            <Bell alerts={alerts} /></>}
            <ThemeToggle initial={theme} />
            <div className="clock" title="Today"><Icon name="clock" size={16} className="cicon" />{new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Dubai" }).format(new Date())}</div>
            <details className="who-menu"><summary className="who" aria-label="Your menu: help and sign out"><span className="avatar" aria-hidden>{ctx.fullName.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span><span><b>{ctx.fullName}</b><br />{role?.roleName}{ctx.allBranches ? " · all branches" : ""}</span></summary>
              <div className="who-pop">
                <a href="/help">User guide</a>
                <a href="/help#flows">Process flows</a>
                {!ctx.pinOnly && <a href="/me">My HR</a>}
                {!ctx.pinOnly && <a href="/me/pin">Tablet PIN</a>}
                {!ctx.pinOnly && <MenuChoice mine={myMenu} company={style.menu_layout} />}
                <form action={logoutAction}><button type="submit">Sign out</button></form>
              </div>
            </details>
          </header>
        </div>
        <div>
          <main className="main"><BackBar menu={menuPaths} />{children}</main>
          {/* Labels the phone card lists before first paint, so nothing shifts when the page hydrates. */}
          <script dangerouslySetInnerHTML={{ __html: PHONE_TABLES_INLINE }} /><PhoneTables /><ListTools /><ListPager user={ctx.userId} defaultSize={pageSize} /><RecentSearch user={ctx.userId} /><AutoLabels /><AddNewEverywhere kinds={quickKinds(ctx)} /><SearchSelects /><FileSizeGuard /><Suspense fallback={null}><FormErrors /><ScrollTopAfterSave /><KeepPlace /></Suspense><LiveTotals /><FieldRules />
        </div>
      </div>
    );
  }
  return (
    <div className="app">
      <aside className="side">
        <input type="checkbox" id="navtoggle" className="navtoggle" aria-hidden />
        {/* The company logo leads the bar; PROfix shows once, as "Powered by PROfix". */}
        <div className="brand brand-co"><div className="client">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={style.logo || "/sflogo.png"} alt="Company logo" width={74} height={40} style={{ objectFit: "contain" }} /><span><b>Superfix</b>{branches.length} branch{branches.length === 1 ? "" : "es"}</span></div>
          <label htmlFor="navtoggle" className="menubtn" aria-label="Open or close the menu"><span className="mb-open">☰ Menu</span><span className="mb-close">✕ Close</span></label></div>
        <div className="side-powered"><PoweredBy dark /></div>
        <SideNav groups={groups} />
        <div className="side-foot">
          <div>Signed in as <b>{ctx.fullName}</b><br />{role?.roleName}{ctx.allBranches ? " · All branches" : ""}</div>
          <form action={logoutAction}><button type="submit">Sign out</button></form>
        </div>
      </aside>
      <div>
        <header className="top">
          {!ctx.pinOnly && <Link href="/" className="homebtn homebtn-light" aria-label="Home"><Icon name="home" size={16} /><span>Home</span></Link>}
          <GlobalSearch placeholder="Search anything: name, mobile, plate, VIN, enquiry, quotation, job card, invoice, part no.">
            <Icon name="search" size={18} className="sicon" />
          </GlobalSearch>
          {branches.length > 1 ? (
            <form action={switchBranchAction}>
              <input type="hidden" name="$back" value="/" />
              <AutoSubmitSelect name="branch_id" defaultValue={ctx.allBranches && ctx.viewAll ? "all" : ctx.currentBranchId ?? ""} aria-label="Branch" style={{ minWidth: 190 }}
                title={ctx.allBranches && ctx.viewAll ? `Lists show every branch. New documents go to ${curCode}.` : undefined}>
                {ctx.allBranches && <option value="all">All branches (new in {curCode})</option>}{branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name_en}</option>)}
              </AutoSubmitSelect>
            </form>
          ) : (
            <span className="pill">{branches[0]?.code} · {branches[0]?.name_en}</span>
          )}
          {!ctx.pinOnly && <><RecentDocs user={ctx.userId} /><FindFeature items={features} />
          <HelpTour allowed={TOPICS.filter(sees).map((t) => t.slug)} />
          <Bell alerts={alerts} /></>}
          <ThemeToggle initial={theme} />
          <div className="clock" title="Today"><Icon name="clock" size={16} className="cicon" />{new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Dubai" }).format(new Date())}</div>
          <details className="who-menu"><summary className="who" aria-label="Your menu: help and sign out"><span className="avatar" aria-hidden>{ctx.fullName.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span><span><b>{ctx.fullName}</b><br />{role?.roleName}{ctx.allBranches ? " · all branches" : ""}</span></summary>
            <div className="who-pop">
              <a href="/help">User guide</a>
              <a href="/help#flows">Process flows</a>
              {!ctx.pinOnly && <a href="/me">My HR</a>}
              {!ctx.pinOnly && <a href="/me/pin">Tablet PIN</a>}
              {!ctx.pinOnly && <MenuChoice mine={myMenu} company={style.menu_layout} />}
              <form action={logoutAction}><button type="submit">Sign out</button></form>
            </div>
          </details>
        </header>
        <main className="main"><BackBar menu={menuPaths} />{children}</main>
        {/* Labels the phone card lists before first paint, so nothing shifts when the page hydrates. */}
        <script dangerouslySetInnerHTML={{ __html: PHONE_TABLES_INLINE }} /><PhoneTables /><ListTools /><ListPager user={ctx.userId} defaultSize={pageSize} /><RecentSearch user={ctx.userId} /><AutoLabels /><AddNewEverywhere kinds={quickKinds(ctx)} /><SearchSelects /><FileSizeGuard /><Suspense fallback={null}><FormErrors /><ScrollTopAfterSave /><KeepPlace /></Suspense><LiveTotals /><FieldRules />
      </div>
    </div>
  );
}
