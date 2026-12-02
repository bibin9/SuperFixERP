"use client";
import { Fragment, useEffect, useState } from "react";

let seq = 0;
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { quickSpecAction } from "@/app/actions-quick";
import type { QuickSpec } from "@/lib/services/quick-add";
import { QuickAdd } from "./QuickAdd";

/**
 * "+ Add new" beside every dropdown that comes from a master list (UAT, 2 Dec): a part, supplier, service, bay,
 * tax code, payment method, leave type, pick-list value and so on is added from the screen the user is on, through
 * the same checks as its master screen, and the dropdown selects it. Nobody leaves the page.
 *
 * A dropdown says which list it is with data-add="<kind>", or it is known by its field name (item_id, supplier_id…).
 * data-add="off" leaves a dropdown alone. Only dropdowns of forms that save something get it (not filters), and
 * only for lists this user may add to (checked again when saving).
 */
const BY_NAME: Record<string, string> = {
  item_id: "items", supplier_id: "suppliers", service_id: "services", customer_id: "customer", vehicle_id: "vehicle",
  bay_id: "bays", bank_account_id: "bank-accounts", department_id: "departments", designation_id: "designations",
  wps_agent_id: "wps-agents", shift_id: "shifts", leave_type: "leave-types", vat_code: "tax-codes", method: "payment-methods",
  title: "titles", registered_in: "plates", nationality: "countries", country_code: "countries", template_code: "letter-templates",
  component: "salary-components", delay_reason: "list:delay_reason", price_level: "list:price_level", licence_authority: "list:licence_authority",
  make: "vehicle-makes", model: "vehicle-models", colour: "vehicle-colours", insurance_company: "insurance-companies",
  payment_terms_days: "payment-terms", skill_id: "skills",
  emirate: "list:emirate", expense_type: "list:expense_type", uom: "list:uom", bay_type: "list:bay_type",
};

/** The list a dropdown is filled from, or null. */
function kindOf(sel: HTMLSelectElement): string | null {
  const tag = sel.dataset.add;
  if (tag) return tag === "off" ? null : tag;
  const name = sel.name.replace(/\[.*\]$/, "").replace(/^(new_|x_|l_|l\d+_)/, "");
  return BY_NAME[name] ?? null;
}

function allowed(kind: string, kinds: string[]) {
  return kinds.includes(kind) || (kind.startsWith("list:") && kinds.includes("list:*"));
}

/** Pressing the button loads the short form for that list, then opens it. */
function AddNew({ kind, sel }: { kind: string; sel: HTMLSelectElement }) {
  const [spec, setSpec] = useState<QuickSpec | null>(null);
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  // Some pick lists keep the name itself as the value (the option has no separate code).
  const valueIsLabel = [...sel.options].filter((o) => o.value).every((o) => o.value === o.text) && [...sel.options].some((o) => o.value);
  if (gone) return null;
  if (spec) return <QuickAdd spec={spec} selectEl={sel} autoOpen={n} valueIsLabel={valueIsLabel} ownerFrom={kind === "vehicle" ? "customer_id" : undefined} label="+ Add new" />;
  return (
    <button type="button" className="btn ghost sm quickadd" data-quickadd={kind} disabled={busy} aria-label="Add a new one to this list"
      onClick={async () => { setBusy(true); const s = await quickSpecAction(kind); setBusy(false); if (!s) { setGone(true); return; } setSpec(s); setN((x) => x + 1); }}>
      {busy ? "…" : "+ Add new"}
    </button>
  );
}

export function AddNewEverywhere({ kinds }: { kinds: string[] }) {
  const path = usePathname();
  const [spots, setSpots] = useState<{ key: number; kind: string; sel: HTMLSelectElement; host: HTMLElement }[]>([]);
  const key = kinds.join(",");
  useEffect(() => {
    if (!kinds.length) return;
    const attach = () => {
      const found: { key: number; kind: string; sel: HTMLSelectElement; host: HTMLElement }[] = [];
      document.querySelectorAll<HTMLSelectElement>("main select").forEach((sel) => {
        if (sel.dataset.addDone || sel.disabled || sel.multiple || sel.closest("dialog")) return;
        const kind = kindOf(sel);
        if (!kind || !allowed(kind, kinds)) return;
        // Only forms that save (POST); not filters and lists that only search.
        const form = sel.form;
        if (!form || (form.getAttribute("method") ?? "get").toLowerCase() !== "post") return;
        sel.dataset.addDone = "1";
        // A dropdown that already has its own "+ New" keeps it.
        const near = sel.closest(".picker, .field") ?? sel.parentElement;
        if (near?.querySelector(".quickadd")) return;
        const host = document.createElement("span");
        host.className = "addnew-host";
        sel.insertAdjacentElement("afterend", host);
        found.push({ key: ++seq, kind, sel, host });
      });
      if (found.length) setSpots((cur) => [...cur.filter((x) => x.host.isConnected), ...found]);
    };
    attach();
    const mo = new MutationObserver(() => attach());
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, path]);
  return <>{spots.filter((x) => x.host.isConnected).map((x) => <Fragment key={x.key}>{createPortal(<AddNew kind={x.kind} sel={x.sel} />, x.host)}</Fragment>)}</>;
}
