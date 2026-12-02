"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Every dropdown can be searched (UAT, 2 Dec): a dropdown with more than a few choices gets a search box in its place.
 * Typing filters the choices (by any word of the text or the group); arrow keys and Enter pick one. The real
 * <select> stays in the form, hidden, and is set as if picked by hand (change event), so forms, required checks,
 * "+ Add new" and auto-submitting filters work as before. data-search="off" leaves a dropdown as it is.
 */
const MIN_OPTIONS = 6;
const live = new Map<HTMLSelectElement, () => void>();

function enhance(sel: HTMLSelectElement) {
  if (sel.dataset.ss || sel.multiple || sel.size > 1 || sel.dataset.search === "off") return;
  // Work, part and service pickers can always be searched, however short the list (UAT, 2 Dec).
  const always = sel.dataset.search === "on" || /(item_id|service_id|pick|\.item)$/.test(sel.name);
  if (!always && sel.options.length < MIN_OPTIONS) return;
  sel.dataset.ss = "1";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "ss-input";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-autocomplete", "list");
  const lab = sel.getAttribute("aria-label") ?? (sel.id ? document.querySelector(`label[for="${CSS.escape(sel.id)}"]`)?.textContent : null)
    ?? sel.closest(".field")?.querySelector("label")?.textContent ?? "Choose";
  input.setAttribute("aria-label", `${lab.trim()} (type to search)`);
  if (sel.style.cssText) input.style.cssText = sel.style.cssText;
  sel.insertAdjacentElement("afterend", input);

  const list = document.createElement("div");
  list.className = "ss-list";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  // A popup (modal dialog) sits above the page: its list must be inside it to be seen.
  (sel.closest("dialog") ?? document.body).appendChild(list);

  let items: { el: HTMLDivElement; opt: HTMLOptionElement }[] = [];
  let active = -1;
  let open = false;

  const current = () => sel.options[sel.selectedIndex];
  const show = () => {
    const o = current();
    const blank = !o || !o.value;
    input.value = blank ? "" : o.text;
    input.placeholder = blank ? `${(o?.text ?? "Choose").replace(/…$/, "")} (type to search)` : "";
    input.disabled = sel.disabled;
    input.required = false;
  };
  const place = () => {
    const r = input.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    list.style.left = `${Math.max(4, r.left)}px`;
    list.style.minWidth = `${r.width}px`;
    list.style.maxWidth = `${Math.max(r.width, 320)}px`;
    if (below < 220 && r.top > below) { list.style.top = ""; list.style.bottom = `${window.innerHeight - r.top + 2}px`; list.style.maxHeight = `${Math.min(320, r.top - 8)}px`; }
    else { list.style.bottom = ""; list.style.top = `${r.bottom + 2}px`; list.style.maxHeight = `${Math.min(320, below - 8)}px`; }
  };
  const render = (q: string) => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    list.textContent = "";
    items = [];
    let lastGroup: string | null = null;
    for (const opt of Array.from(sel.options)) {
      const group = opt.parentElement instanceof HTMLOptGroupElement ? opt.parentElement.label : "";
      const hay = `${opt.text} ${group}`.toLowerCase();
      if (words.length && !words.every((w) => hay.includes(w))) continue;
      if (words.length && !opt.value) continue; // the "Choose…" line is not a result
      if (group && group !== lastGroup) {
        const g = document.createElement("div"); g.className = "ss-group"; g.textContent = group; list.appendChild(g);
      }
      lastGroup = group || lastGroup;
      const el = document.createElement("div");
      el.className = "ss-opt" + (opt.disabled ? " dis" : "") + (opt.selected && opt.value ? " sel" : "");
      el.setAttribute("role", "option");
      el.textContent = opt.text;
      el.addEventListener("mousedown", (e) => { e.preventDefault(); if (!opt.disabled) choose(opt); });
      list.appendChild(el);
      items.push({ el, opt });
    }
    if (!items.length) { const n = document.createElement("div"); n.className = "ss-none"; n.textContent = "Nothing matches. Use + Add new if it is missing."; list.appendChild(n); }
    active = items.findIndex((x) => !x.opt.disabled && (words.length ? true : x.opt.selected));
    mark();
  };
  const mark = () => items.forEach((x, i) => { x.el.classList.toggle("on", i === active); if (i === active) x.el.scrollIntoView({ block: "nearest" }); });
  const openList = () => {
    if (sel.disabled) return;
    open = true; list.hidden = false; input.setAttribute("aria-expanded", "true");
    place(); render("");
  };
  const closeList = () => { open = false; list.hidden = true; input.setAttribute("aria-expanded", "false"); show(); };
  const choose = (opt: HTMLOptionElement) => {
    sel.value = opt.value;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    closeList();
    // A controlled dropdown (e.g. "+ Choose a complaint…") may put itself back: show what it holds then.
    setTimeout(show, 0);
  };

  input.addEventListener("focus", () => { openList(); input.select(); });
  input.addEventListener("click", () => { if (!open) openList(); });
  input.addEventListener("input", () => { if (!open) openList(); render(input.value); });
  input.addEventListener("blur", () => setTimeout(closeList, 120));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); if (!open) openList();
      const step = e.key === "ArrowDown" ? 1 : -1;
      for (let i = active + step; i >= 0 && i < items.length; i += step) if (!items[i].opt.disabled) { active = i; break; }
      mark();
    } else if (e.key === "Enter") {
      if (open && items[active]) { e.preventDefault(); choose(items[active].opt); }
    } else if (e.key === "Escape") { if (open) { e.preventDefault(); closeList(); } }
    else if (e.key === "Tab") { if (open && input.value && items[active] && items.length === 1) choose(items[active].opt); }
  });
  sel.addEventListener("change", show);
  sel.addEventListener("invalid", () => { input.classList.add("ss-invalid"); input.focus(); });
  sel.addEventListener("change", () => input.classList.remove("ss-invalid"));
  window.addEventListener("scroll", () => { if (open) place(); }, true);
  window.addEventListener("resize", () => { if (open) place(); });
  // Options or the disabled state changed by the page (e.g. "+ Add new" added one): show it.
  new MutationObserver(show).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
  show();
  live.set(sel, () => { list.remove(); input.remove(); });
}

export function SearchSelects() {
  const path = usePathname();
  useEffect(() => {
    const run = () => {
      // Dropdowns that left the page take their search box and list with them.
      for (const [sel, drop] of live) if (!sel.isConnected) { drop(); live.delete(sel); }
      document.querySelectorAll<HTMLSelectElement>("main select, dialog select").forEach(enhance);
    };
    run();
    const mo = new MutationObserver(() => run());
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [path]);
  return null;
}
