"use client";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Sort and date filter for every list in the app (client, 7 Dec: "date filter and sort by fields wherever grids or
 * lists are showing"). It works on the same lists as the pager (ListPager): any list table (no form fields in its rows)
 * and any card grid.
 *  - Sort: tap a column heading (A to Z, then Z to A), or use "Sort by" over the list, which also works on phones where
 *    the headings are hidden. Numbers, amounts and dates sort as numbers and dates; empty cells always go last.
 *  - Date: every list with a date column gets From and To, with quick picks (Today, Last 7 days, This month, Last month).
 *    A list with several date columns lets you choose which one. Rows outside the dates are hidden, so the pager,
 *    the count and printing follow the filter.
 *  - A list the server sends in blocks (Older / Newer links) names the date column the server filters on
 *    (data-server-dates); filtering on that column reloads the list from the server with ?from= and ?to=,
 *    so the dates cover all of its history and not only the block on the screen.
 * The choice is kept for the screen while the browser tab is open, so coming back to a list keeps its sort and dates.
 * Tables marked .no-sort, report tables and tables of grouped rows are left as they are.
 */
type Kind = "date" | "num" | "text";
type State = { col: number; dir: 1 | -1; dcol: number; from: string; to: string };
type Col = { i: number; name: string; kind: Kind };
type Ls = HTMLElement & { _ls?: { state: State; cols: Col[]; grid: boolean; bar?: HTMLElement; own: boolean; n: number; moved?: boolean } };

let busy = false;
const DATE = /(\d{2})\/(\d{2})\/(\d{4})(?:,?\s+(\d{2}):(\d{2}))?/;

function lists(): Ls[] {
  const main = document.querySelector(".main");
  if (!main) return [];
  const t = Array.from(main.querySelectorAll("table")).filter((x) => !x.matches(".report,.no-pager,.no-sort,.matrix") && !x.closest(".no-pager,.no-sort,.htour,dialog")
    && !x.querySelector("tbody :is(input:not([type=hidden]),select,textarea)") && x.tHead?.rows.length === 1 && x.tBodies.length === 1);
  return [...t, ...Array.from(main.querySelectorAll(".cardgrid:not(.no-pager):not(.no-sort)"))] as Ls[];
}
const grid = (l: Element) => l.tagName !== "TABLE";
const heads = (l: Element) => (grid(l) ? [] : Array.from((l as HTMLTableElement).tHead!.rows[0].cells));
function rows(l: Element): HTMLElement[] {
  // A "No orders" row across the whole table is a note, not a row of the list.
  if (!grid(l)) return Array.from((l as HTMLTableElement).tBodies[0].rows).filter((r) => !(r.cells.length === 1 && r.cells[0].colSpan > 1));
  return Array.from(l.children).filter((e) => !e.classList.contains("pgbar") && !e.classList.contains("lsbar")) as HTMLElement[];
}
/** The text a row gives for a column. A card has two pseudo columns: its title (first bold text) and its first date. */
function cell(r: HTMLElement, i: number, g: boolean): string {
  if (g) {
    if (i === 0) return (r.querySelector("b,strong,h3")?.textContent ?? r.textContent ?? "").trim();
    return r.dataset.date ?? (r.textContent ?? "").match(DATE)?.[0] ?? "";
  }
  const c = (r as HTMLTableRowElement).cells[i];
  return c ? (c.getAttribute("data-sort") ?? c.textContent ?? "").replace(/\s+/g, " ").trim() : "";
}
function dateVal(s: string): number | null {
  const m = s.match(DATE);
  if (!m) { const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/); return iso ? Date.UTC(+iso[1], +iso[2] - 1, +iso[3]) : null; }
  return Date.UTC(+m[3], +m[2] - 1, +m[1], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
}
function numVal(s: string): number | null {
  let t = s.replace(/AED|Dhs?|%|\bh\b|hrs?|days?|×/gi, "").replace(/[,\s]/g, "");
  const neg = /^\(.*\)$/.test(t); if (neg) t = t.slice(1, -1);
  const first = t.split("/")[0];
  if (!/^-?\d+(\.\d+)?$/.test(first)) return null;
  return neg ? -Number(first) : Number(first);
}
/** A column is dates or numbers when most of its filled cells are; otherwise it sorts as text. */
function kindOf(l: Element, i: number): Kind {
  const g = grid(l);
  if (g) return i === 0 ? "text" : "date";
  const vals = rows(l).map((r) => cell(r, i, false)).filter((v) => v && v !== "-" && v !== "—");
  // An empty list (say, no rows in the dates chosen) goes by the heading, so its dates can still be cleared.
  if (!vals.length) return /date|when|made|taken|added|due|promised|created|posted|^on$/i.test(heads(l)[i]?.textContent ?? "") ? "date" : "text";
  const dates = vals.filter((v) => DATE.test(v) && v.length <= 40).length;
  if (dates / vals.length >= 0.6) return "date";
  const nums = vals.filter((v) => numVal(v) !== null).length;
  return nums / vals.length >= 0.8 ? "num" : "text";
}
const fit = (l: Element) => {
  // Grouped rows (a heading row across the table) cannot be sorted without losing their groups.
  if (grid(l)) return rows(l).length > 0;
  const n = heads(l).reduce((s, c) => s + (c.colSpan || 1), 0);
  return rows(l).every((r) => Array.from((r as HTMLTableRowElement).cells).reduce((s, c) => s + (c.colSpan || 1), 0) === n || (r as HTMLTableRowElement).cells.length === 1);
};
const key = (l: Element) => `sf.list.${location.pathname}.${lists().indexOf(l as Ls)}`;
const serverCol = (): string => (document.querySelector("[data-server-dates]") as HTMLElement | null)?.dataset.serverDates ?? "";

function load(l: Ls, cols: Col[]): State {
  let s: Partial<State> = {};
  try { s = JSON.parse(sessionStorage.getItem(key(l)) ?? "{}"); } catch { /* nothing kept */ }
  const dates = cols.filter((c) => c.kind === "date");
  const sp = new URLSearchParams(location.search), sc = serverCol();
  const server = sc ? cols.find((c) => c.kind === "date" && c.name === sc) : undefined;
  const st: State = { col: typeof s.col === "number" && cols.some((c) => c.i === s.col) ? s.col : -1, dir: s.dir === -1 ? -1 : 1,
    dcol: typeof s.dcol === "number" && dates.some((c) => c.i === s.dcol) ? s.dcol : (server ?? dates[0])?.i ?? -1, from: s.from ?? "", to: s.to ?? "" };
  // The address wins for the server's own date column (a bookmarked or shared link).
  if (server && (sp.get("from") || sp.get("to") || st.dcol === server.i)) { st.dcol = server.i; st.from = sp.get("from") ?? ""; st.to = sp.get("to") ?? ""; }
  return st;
}
/**
 * A list that already has the screen's own From and To (the audit log, statements, financial reports, attendance and
 * the like) keeps that filter; it gets the sort only, so a screen never shows two sets of dates.
 */
const DATE_INPUT = "input[type=date]:is([name=from],[name=asof])";
function ownDates(l: Element): boolean {
  if (l.closest(".card")?.querySelector(DATE_INPUT)) return true;
  return Array.from(document.querySelectorAll(`.main form:has(${DATE_INPUT})`)).some((f) => f.getAttribute("method")?.toLowerCase() !== "post"
    && !f.querySelector("table") && !f.closest(".card")?.querySelector("table"));
}
const save = (l: Ls) => { try { sessionStorage.setItem(key(l), JSON.stringify(l._ls!.state)); } catch { /* private mode */ } };

function apply(l: Ls): boolean {
  const { state, cols } = l._ls!;
  const g = grid(l);
  const all = rows(l);
  // Sort: a stable sort on the original order, so ties keep the server's order.
  all.forEach((r, i) => { if (!r.dataset.lsOrig) r.dataset.lsOrig = String(i); });
  const col = cols.find((c) => c.i === state.col);
  const sorted = [...all].sort((a, b) => {
    if (col) {
      const va = cell(a, col.i, g), vb = cell(b, col.i, g);
      const pa = col.kind === "date" ? dateVal(va) : col.kind === "num" ? numVal(va) : (va || null);
      const pb = col.kind === "date" ? dateVal(vb) : col.kind === "num" ? numVal(vb) : (vb || null);
      if (pa === null && pb !== null) return 1;
      if (pb === null && pa !== null) return -1;
      if (pa !== null && pb !== null) {
        const d = typeof pa === "number" && typeof pb === "number" ? pa - pb : String(pa).localeCompare(String(pb), "en", { numeric: true, sensitivity: "base" });
        if (d) return d * state.dir;
      }
    }
    return Number(a.dataset.lsOrig) - Number(b.dataset.lsOrig);
  });
  // Rows are only moved once someone sorts, so a list nobody sorted is left exactly as the server drew it.
  if ((col || l._ls!.moved) && sorted.some((r, i) => r !== all[i])) {
    l._ls!.moved = !!col;
    const parent = g ? l : (l as HTMLTableElement).tBodies[0];
    const tail = g ? l.querySelector(":scope > .pgbar") : null;
    sorted.forEach((r) => parent.insertBefore(r, tail));
  }
  // Dates
  const from = state.from ? Date.UTC(+state.from.slice(0, 4), +state.from.slice(5, 7) - 1, +state.from.slice(8, 10)) : null;
  const to = state.to ? Date.UTC(+state.to.slice(0, 4), +state.to.slice(5, 7) - 1, +state.to.slice(8, 10)) + 86400000 - 1 : null;
  let shown = 0, changed = false;
  for (const r of sorted) {
    let hide = false;
    if (state.dcol >= 0 && (from !== null || to !== null)) {
      const v = dateVal(cell(r, state.dcol, g));
      hide = v === null || (from !== null && v < from) || (to !== null && v > to);
    }
    if (hide !== r.hasAttribute("data-df-hide")) changed = true;
    if (hide) r.setAttribute("data-df-hide", ""); else { r.removeAttribute("data-df-hide"); shown++; }
  }
  // The pager counts only the rows left by the dates, so it pages again when they change.
  if (changed) queueMicrotask(() => document.dispatchEvent(new Event("sf:lists")));
  // Headings show the sort.
  heads(l).forEach((th, i) => {
    if (!cols.some((c) => c.i === i)) return;
    th.setAttribute("aria-sort", state.col === i ? (state.dir === 1 ? "ascending" : "descending") : "none");
  });
  const bar = l._ls!.bar;
  if (bar) {
    const filtered = !!(state.dcol >= 0 && (state.from || state.to));
    const cnt = bar.querySelector(".ls-count") as HTMLElement | null;
    const txt = filtered ? `${shown} of ${all.length} in these dates` : "";
    if (cnt && cnt.textContent !== txt) cnt.textContent = txt;
    const clr = bar.querySelector("[data-ls-clear]") as HTMLElement | null;
    if (clr) clr.hidden = !filtered;
    const msg = bar.querySelector(".ls-msg") as HTMLElement | null;
    if (msg) msg.hidden = !(state.from && state.to && state.from > state.to);
  }
  return changed;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
function barHtml(l: Ls): string {
  const { state, cols } = l._ls!;
  const dates = l._ls!.own ? [] : cols.filter((c) => c.kind === "date");
  const opt = (v: string | number, t: string, on: boolean) => `<option value="${v}"${on ? " selected" : ""}>${esc(t)}</option>`;
  const sortOpts = [opt(-1, "As listed", state.col < 0), ...cols.flatMap((c) => c.kind === "text"
    ? [opt(`${c.i}:1`, `${c.name} (A to Z)`, state.col === c.i && state.dir === 1), opt(`${c.i}:-1`, `${c.name} (Z to A)`, state.col === c.i && state.dir === -1)]
    : c.kind === "date" ? [opt(`${c.i}:-1`, `${c.name} (newest first)`, state.col === c.i && state.dir === -1), opt(`${c.i}:1`, `${c.name} (oldest first)`, state.col === c.i && state.dir === 1)]
    : [opt(`${c.i}:-1`, `${c.name} (high to low)`, state.col === c.i && state.dir === -1), opt(`${c.i}:1`, `${c.name} (low to high)`, state.col === c.i && state.dir === 1)])].join("");
  return `<label class="ls-sort">Sort by <select data-ls="sort" data-search="off" form="ls-none" aria-label="Sort by">${sortOpts}</select></label>`
    + (dates.length ? `<span class="ls-dates" role="group" aria-label="Date filter">`
      + (dates.length > 1 ? `<label>Date <select data-ls="dcol" data-search="off" form="ls-none" aria-label="Date column">${dates.map((c) => opt(c.i, c.name, c.i === state.dcol)).join("")}</select></label>`
        : `<span class="ls-dname">${esc(dates[0].name)}</span>`)
      + `<label>From <input type="date" data-ls="from" form="ls-none" value="${esc(state.from)}" aria-label="From date"></label>`
      + `<label>To <input type="date" data-ls="to" form="ls-none" value="${esc(state.to)}" aria-label="To date"></label>`
      + `<span class="ls-quick"><button type="button" class="btn ghost sm" data-ls-q="today">Today</button><button type="button" class="btn ghost sm" data-ls-q="7">Last 7 days</button>`
      + `<button type="button" class="btn ghost sm" data-ls-q="month">This month</button><button type="button" class="btn ghost sm" data-ls-q="last">Last month</button>`
      + `<button type="button" class="btn ghost sm" data-ls-clear>Clear dates</button></span>`
      + `<span class="ls-msg" role="alert" hidden>From is after To, so nothing can match.</span><span class="ls-count muted small" aria-live="polite"></span></span>` : "");
}

/**
 * When the bar shows: a list of two rows or more; a list the server holds in blocks (its dates reach rows not on the
 * screen, so even a short or empty list can be filtered); or any list with dates chosen, so they can be cleared.
 */
function wanted(l: Ls): boolean {
  const st = l._ls!.state;
  if (rows(l).length >= 2 || st.from || st.to) return true;
  const sc = serverCol();
  return !!sc && !l._ls!.own && l._ls!.cols.some((c) => c.kind === "date" && c.name === sc);
}

function colsOf(l: Ls): Col[] {
  if (grid(l)) return [{ i: 0, name: "Number", kind: "text" }, ...(rows(l).some((r) => DATE.test(r.dataset.date ?? r.textContent ?? "")) ? [{ i: 1, name: "Date", kind: "date" as Kind }] : [])];
  // A heading for screen readers only (an Actions column of buttons) is not a column to sort.
  const seen = (th: Element) => { const c = th.cloneNode(true) as Element; c.querySelectorAll(".vh").forEach((x) => x.remove()); return (c.textContent ?? "").replace(/\s+/g, " ").trim(); };
  return heads(l).map((th, i) => ({ i, name: seen(th), kind: kindOf(l, i) })).filter((c) => c.name && !heads(l)[c.i].classList.contains("no-sort"));
}

function setup(l: Ls) {
  if (l._ls) {
    // New rows (a refresh, other dates from the server): the columns are read again, keeping the choices made.
    const n = rows(l).length;
    if (n === l._ls.n) return;
    l._ls.n = n;
    const cols = colsOf(l);
    if (JSON.stringify(cols) === JSON.stringify(l._ls.cols)) return;
    l._ls.cols = cols;
    const st = l._ls.state, dates = cols.filter((c) => c.kind === "date");
    if (!cols.some((c) => c.i === st.col)) st.col = -1;
    if (!l._ls.own && !dates.some((c) => c.i === st.dcol)) st.dcol = dates[0]?.i ?? -1;
    if (l._ls.bar) l._ls.bar.innerHTML = barHtml(l);
    return;
  }
  const g = grid(l);
  const cols = colsOf(l);
  if (!cols.length) return;
  const own = ownDates(l);
  l._ls = { state: { col: -1, dir: 1, dcol: -1, from: "", to: "" }, cols, grid: g, own, n: rows(l).length };
  l._ls.state = load(l, cols);
  if (own) Object.assign(l._ls.state, { dcol: -1, from: "", to: "" });
  heads(l).forEach((th, i) => {
    if (!cols.some((c) => c.i === i)) return;
    th.classList.add("ls-th"); th.tabIndex = 0; th.title = "Sort by this column";
  });
  const bar = document.createElement("div");
  bar.className = "lsbar no-print";
  bar.innerHTML = barHtml(l);
  (bar as HTMLElement & { _list?: Ls })._list = l;
  // The bar goes just above the list (above its scroll box when it has one).
  const anchor = l.parentElement?.classList.contains("tablewrap") && l.parentElement.children.length === 1 ? l.parentElement : l;
  anchor.before(bar);
  l._ls.bar = bar;
  bar.hidden = !wanted(l);
}

function sortBy(l: Ls, i: number, dir?: 1 | -1) {
  const st = l._ls!.state, c = l._ls!.cols.find((x) => x.i === i);
  if (i < 0 || !c) { st.col = -1; st.dir = 1; }
  else if (dir) { st.col = i; st.dir = dir; }
  else if (st.col === i) st.dir = st.dir === 1 ? -1 : 1;
  else { st.col = i; st.dir = c.kind === "text" ? 1 : -1; }
  save(l);
  const sel = l._ls!.bar?.querySelector("[data-ls=sort]") as HTMLSelectElement | null;
  if (sel) sel.value = st.col < 0 ? "-1" : `${st.col}:${st.dir}`;
  busy = true; try { apply(l); } finally { busy = false; }
}

function renderAll() {
  if (busy) return;
  busy = true;
  try {
    const ls = lists();
    document.querySelectorAll(".main .lsbar").forEach((b) => {
      const l = (b as HTMLElement & { _list?: Ls })._list;
      if (!l || !ls.includes(l) || !l.isConnected) b.remove();
    });
    for (const l of ls) {
      if (!fit(l)) continue;
      setup(l);
      if (!l._ls) continue;
      if (l._ls.bar) l._ls.bar.hidden = !wanted(l);
      apply(l);
    }
  } finally { busy = false; }
}

export function ListTools() {
  const path = usePathname();
  const router = useRouter();
  useEffect(() => {
    renderAll();
    const main = document.querySelector(".main");
    if (!main) return;
    const ours = (n: Node) => n instanceof Element && (n.classList.contains("lsbar") || !!n.closest(".lsbar") || n.classList.contains("pgbar") || !!n.closest(".pgbar"));
    const ob = new MutationObserver((recs) => {
      if (busy || recs.every((r) => ours(r.target) || [...r.addedNodes, ...r.removedNodes].every(ours))) return;
      requestAnimationFrame(renderAll);
    });
    ob.observe(main, { childList: true, subtree: true });
    const listOf = (e: Element): Ls | undefined => (e.closest(".lsbar") as (HTMLElement & { _list?: Ls }) | null)?._list;
    /** New dates: filter on the screen, and reload from the server when the list is held there in blocks. */
    const setDates = (l: Ls, from: string, to: string) => {
      const st = l._ls!.state; st.from = from; st.to = to; save(l);
      const bar = l._ls!.bar!;
      (bar.querySelector("[data-ls=from]") as HTMLInputElement).value = from;
      (bar.querySelector("[data-ls=to]") as HTMLInputElement).value = to;
      busy = true; try { apply(l); } finally { busy = false; }
      const sc = serverCol(), col = l._ls!.cols.find((c) => c.i === st.dcol);
      if (sc && col?.name === sc && !(from && to && from > to)) {
        const sp = new URLSearchParams(location.search);
        if ((sp.get("from") ?? "") === from && (sp.get("to") ?? "") === to) return;
        sp.delete("older");
        if (from) sp.set("from", from); else sp.delete("from");
        if (to) sp.set("to", to); else sp.delete("to");
        const q = sp.toString();
        router.replace(q ? `${location.pathname}?${q}` : location.pathname, { scroll: false });
      }
    };
    const click = (e: Event) => {
      const t = e.target as Element;
      const th = t.closest?.("th.ls-th") as HTMLTableCellElement | null;
      if (th) {
        const l = th.closest("table") as Ls;
        if (l?._ls) sortBy(l, th.cellIndex);
        return;
      }
      const q = t.closest?.(".lsbar [data-ls-q]") as HTMLElement | null;
      if (q) {
        const l = listOf(q); if (!l?._ls) return;
        // Today is the day in the UAE (as the server counts it), whatever the device's own clock says.
        const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date()).split("-").map(Number);
        const day = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm, dd)).toISOString().slice(0, 10);
        let f = day(y, m - 1, d), to = f;
        if (q.dataset.lsQ === "7") f = day(y, m - 1, d - 6);
        if (q.dataset.lsQ === "month") f = day(y, m - 1, 1);
        if (q.dataset.lsQ === "last") { f = day(y, m - 2, 1); to = day(y, m - 1, 0); }
        setDates(l, f, to);
        return;
      }
      const c = t.closest?.(".lsbar [data-ls-clear]") as HTMLElement | null;
      if (c) { const l = listOf(c); if (l?._ls) setDates(l, "", ""); }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const th = (e.target as Element).closest?.("th.ls-th") as HTMLTableCellElement | null;
      if (!th) return;
      e.preventDefault();
      const l = th.closest("table") as Ls;
      if (l?._ls) sortBy(l, th.cellIndex);
    };
    const change = (e: Event) => {
      const s = e.target as HTMLInputElement | HTMLSelectElement;
      if (!s.closest?.(".lsbar")) return;
      e.stopPropagation();
      const l = listOf(s); if (!l?._ls) return;
      const st = l._ls.state;
      if (s.dataset.ls === "sort") { const [i, d] = s.value.split(":").map(Number); sortBy(l, i, (d === -1 ? -1 : 1)); return; }
      if (s.dataset.ls === "dcol") { st.dcol = Number(s.value); setDates(l, st.from, st.to); return; }
      if (s.dataset.ls === "from") setDates(l, s.value, st.to);
      if (s.dataset.ls === "to") setDates(l, st.from, s.value);
    };
    main.addEventListener("click", click);
    main.addEventListener("keydown", key as EventListener);
    main.addEventListener("change", change, true);
    return () => {
      ob.disconnect(); main.removeEventListener("click", click); main.removeEventListener("keydown", key as EventListener); main.removeEventListener("change", change, true);
      document.querySelectorAll(".main .lsbar").forEach((b) => b.remove());
      lists().forEach((l) => { delete l._ls; });
    };
  }, [path, router]);
  return null;
}
