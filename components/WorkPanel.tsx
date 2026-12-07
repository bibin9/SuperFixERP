import { ItemTag } from "./ItemTag";
import { tagOf, type ItemTag as ItemTagT } from "@/lib/services/item-tags";
import { stockText } from "@/lib/services/masters";
import { AutoAddPick } from "./AutoAddPick";
import { StickyGuard } from "./StickyGuard";
import { SaveSwitch } from "./SaveSwitch";
import { AnswerTally } from "./AnswerTally";
import { ScanBox } from "@/components/ScanBox";
import { addBundleAction, removeBundleAction, removeLineAction, saveQuotationAction, sendQuotationAction, staffDecisionAction, issueAction, returnToStoreAction, withdrawLineAction } from "@/app/actions";
import { serialAction, poSaveOrderAction, poStepAction } from "@/app/actions-ops";
import { addPickedLineAction, requestPartFromBranchAction, orderPartAction } from "@/app/actions-quote";
import type { LineSourcing } from "@/lib/services/part-sourcing";
import type { JobLinePo } from "@/lib/services/job-po";
import { PoPill } from "./JobPoPanel";
import { Link, Money, Status, ItemLink } from "./ui";
import { D, fmtAED } from "@/lib/money";
import { QuickAdd } from "./QuickAdd";
import { Popup } from "./Popup";
import { ConfirmButton } from "./ConfirmButton";
import { BulkSet } from "./BulkSet";
import type { QuickSpec } from "@/lib/services/quick-add";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
type Masters = { services: Row[]; items: Row[]; technicians: Row[]; bundles?: Row[] };

/**
 * Work lines and the quotation, shared by the enquiry (before the job card) and the job card
 * (extra work). The owner decides where new lines go; the enquiry id keys the quotation.
 */
/** VAT rate of a line's tax code: standard rated (and reverse charge) 5%, the rest 0%. */
const vatRate = (code: string | null | undefined) => (["SR", "RC"].includes(code ?? "SR") ? "0.05" : "0");
/** Totals of the lines the customer may still pay for (not removed, declined, deferred or withdrawn). */
function sumOf(lines: Row[]) {
  let taxable = D(0), vat = D(0);
  for (const l of lines) {
    if (l.removed || ["declined", "deferred", "withdrawn"].includes(l.approval_status) || !("unit_price" in l)) continue;
    const net = D(D(l.qty).mul(l.unit_price ?? 0).minus(l.discount_amount ?? 0).toFixed(2));
    taxable = taxable.plus(net); vat = vat.plus(D(net.mul(vatRate(l.vat_code)).toFixed(2)));
  }
  return { taxable: taxable.toFixed(2), vat: vat.toFixed(2), total: taxable.plus(vat).toFixed(2) };
}

export function WorkLines(p: {
  /** Brand and item group of each part line (client list, 4 Dec). */
  tags?: Record<string, ItemTagT>;
  owner: { kind: "enquiry" | "job"; id: string }; back: string; lines: Row[]; m: Masters; canEdit: boolean; canSeePrices: boolean;
  /** Client, 7 Dec: a part's name links to its item profile (users who can see stock). */
  itemLinks?: boolean;
  canIssue?: boolean; canWithdraw?: boolean; billedIds?: string[]; discountEdit: boolean; priceEdit: boolean; open: boolean; quick?: { items?: QuickSpec | null; services?: QuickSpec | null };
  /** Open "Found extra work" reports on the job: a bundle added for the only one closes it as quoted. */
  reports?: { id: string; description: string; reported_name?: string }[];
  /** The customer's request and complaints, offered in the "For customer request" column. */
  requests?: string[];
  /** Concerns the customer put off to a later visit: not offered for new work. */
  deferred?: string[];
  /** Job card: parts not in stock here, with the other branches that have them and what is under way. */
  sourcing?: { lines: Record<string, LineSourcing>; limit: number | null; suppliers: { id: string; name_en: string }[]; seeCost: boolean; canTransfer: boolean; canOrder: boolean; canReceive?: boolean } | null;
  /** The Save quotation bar, shown right under the lines it saves (UAT, 2 Dec). */
  save?: React.ReactNode;
  /** Job card: the technician column (who, clock, time, Choose / Change), from jobTechCells. */
  techCells?: Record<string, React.ReactNode>;
  /** Job card (client, 5 Dec): the purchase orders each line is on, shown on the line with their status. */
  poStatus?: Record<string, JobLinePo[]>;
  /** Whether the line's purchase order opens (the user can see purchase orders). */
  poLink?: boolean;
  /** Job card (client, 5 Dec): Raise purchase order and the job's orders, right under the heading. */
  toolbar?: React.ReactNode;
}) {
  const isJob = p.owner.kind === "job";
  // UAT retest, 3 Dec: each line is linked to one of the customer's concerns, picked from a list (one concern: picked for you).
  const deferredLc = new Set((p.deferred ?? []).map((x) => x.toLowerCase()));
  const concerns = (p.requests ?? []).filter((r) => !deferredLc.has(r.toLowerCase()));
  const concernPick = (name: string, form: string, value: string | null | undefined, isNew: boolean) => {
    const v = value ?? ""; // UAT, 3 Dec: a new line is not linked for you; the concern is optional.
    const known = !v || concerns.some((c) => c === v);
    return (
      <select form={form} name={name} defaultValue={v} data-add="off" aria-label="For which customer concern" style={{ minWidth: 140, maxWidth: 220 }}>
        <option value="">{concerns.length ? "Not linked" : "No concerns recorded"}</option>
        {concerns.map((c) => <option key={c} value={c}>{c}</option>)}
        {!known && <option value={v}>{v} (as saved earlier)</option>}
      </select>
    );
  };
  // The work-or-part choices, for the new line and for switching a line not answered yet. A line whose service or
  // part is no longer active keeps it as its own choice.
  const pickOptions = (keep?: string) => (<>
    <optgroup label="Labour and services">{p.m.services.map((s) => <option key={s.id} value={`svc:${s.id}`} data-qty={String(s.standard_hours ?? 1)} data-price={p.canSeePrices ? String(s.labour_rate ?? "") : undefined}>{s.name_en} · {D(s.standard_hours).toString()} h{p.canSeePrices && s.labour_rate ? ` · AED ${s.labour_rate}` : ""}</option>)}</optgroup>
    <optgroup label="Parts and service items">{p.m.items.map((i) => <option key={i.id} value={`item:${i.id}`} data-codes={i.codes} data-qty="1" data-price={p.canSeePrices ? String(i.list_price ?? "") : undefined}>{i.part_no} · {i.description}{i.brand ? ` · ${i.brand}` : ""}{i.item_type === "service" ? " (service)" : ""}{p.canSeePrices ? ` · AED ${i.list_price}` : ""}{stockText(i)}</option>)}</optgroup>
    <optgroup label="Other"><option value="outside">Outside work (type the description)</option></optgroup>
    {keep && keep !== "outside" && !p.m.services.some((s) => `svc:${s.id}` === keep) && !p.m.items.some((i) => `item:${i.id}` === keep) && <option value={keep}>As it is now</option>}
  </>);
  // Technicians are assigned once the approved parts are issued (UAT, 2 Dec).
  const partsWaiting = isJob && p.lines.some((l) => !l.removed && l.approval_status === "approved" && l.item_id && l.item_type !== "service" && D(l.issued_qty ?? 0).lt(l.qty));
  // Each form gets its own request key, so a double press adds the line (or bundle) only once.
  const hidden = (<><input type="hidden" name="owner_kind" value={p.owner.kind} /><input type="hidden" name="owner_id" value={p.owner.id} /><input type="hidden" name="$back" value={p.back} /></>);
  const key = () => <input type="hidden" name="request_key" value={crypto.randomUUID()} />;
  const bundleName = (id: string | null) => p.m.bundles?.find((b) => b.id === id)?.name_en ?? "Bundle";
  // Bundles added to this quote or job, with their live lines: the whole bundle can be removed while none is approved.
  const groups = [...new Set(p.lines.filter((l) => l.bundle_group && !l.removed).map((l) => l.bundle_group as string))].map((g) => {
    const ls = p.lines.filter((l) => l.bundle_group === g && !l.removed);
    return { g, name: bundleName(ls[0].bundle_id), lines: ls, removable: ls.every((l) => l.approval_status === "pending" && !D(l.issued_qty ?? 0).gt(0)) };
  });
  return (
    <div className="card" id="lines">
      <h2>{isJob ? "Job lines" : "Work to quote"}</h2>
      {p.toolbar}
      {/* Lines are changed in the table itself (UAT, 2 Dec): a line the customer has not answered can be edited in
          place, and the empty row at the bottom adds work: pick the work or part first, then qty and price. */}
      {/* UAT retest, 3 Dec: on a quotation, discount and stock details stay folded until asked for. */}
      {!isJob && <label className="small ldtoggle"><input type="checkbox" className="showld" defaultChecked={p.lines.some((l) => !l.removed && D(l.discount_amount ?? 0).gt(0))} /> Show discount and stock details</label>}
      <div className={`tablewrap${isJob ? " ldall" : ""}`} data-live-scope=""><table className="linetable">
        <thead><tr><th>#</th><th>Work or part</th><th>For customer concern</th><th className="num">Qty / hrs</th>{p.canSeePrices && <th className="num">Unit price</th>}{p.canSeePrices && <th className="num ld">Discount</th>}{p.canSeePrices && <th className="num">Line total</th>}<th>Customer</th><th className="ld">Parts</th>{isJob && <th>Technician</th>}<th><span className="vh">Actions</span></th></tr></thead>
        <tbody>{p.lines.map((l) => {
          // Editable in place: not answered by the customer yet, nothing issued, and the page is open for changes.
          const ed = p.canEdit && p.open && l.approval_status === "pending" && !D(l.issued_qty ?? 0).gt(0);
          const service = l.item_type === "service";
          const live = p.canSeePrices && "unit_price" in l;
          return (
          <tr key={l.id} {...(live ? { "data-live": "", "data-qty": String(l.qty), "data-price": String(l.unit_price ?? 0), "data-disc": String(l.discount_amount ?? 0), "data-rate": vatRate(l.vat_code) } : {})}
            {...(l.removed || ["declined", "deferred", "withdrawn"].includes(l.approval_status) ? { "data-skip": "" } : {})}>
            <td>{l.line_no}</td>
            <td>{(() => {
              // Click the line to see what can be done with it (UAT, 2 Dec: too many buttons on the job card).
              const canIssueHere = isJob && p.canIssue && !service && !!l.item_id && l.approval_status === "approved" && D(l.issued_qty).lt(l.qty);
              const canReturn = isJob && p.canIssue && D(l.issued_qty ?? 0).gt(0) && !p.billedIds?.includes(l.id);
              const canSerial = isJob && (p.canIssue || p.canEdit) && Number(l.warranty_months) > 0 && D(l.issued_qty ?? 0).gt(0) && (l.serial_nos ? l.serial_nos.split(", ").length : 0) < D(l.issued_qty).toNumber();
              const canWithdraw = isJob && p.canWithdraw && l.approval_status === "approved" && !p.billedIds?.includes(l.id);
              const canRemove = p.canEdit && p.open && l.approval_status === "pending";
              // UAT, 3 Dec: every line the customer has not answered, the ones brought from the enquiry too, is edited
              // right in the table: its description, and the work or part itself under "Change the work or part".
              if (ed) {
                const cur = l.service_id ? `svc:${l.service_id}` : l.item_id ? `item:${l.item_id}` : "outside";
                return (<>
                  <input form="save-quote" name={`ln.${l.id}.description`} defaultValue={l.description} required maxLength={300} aria-label={`Description of line ${l.line_no}`} style={{ minWidth: 180 }} />
                  <details className="scanmore"><summary className="small">Change the work or part</summary>
                    <select form="save-quote" name={`ln.${l.id}.pick`} defaultValue={cur} data-add="off" aria-label={`Work or part for line ${l.line_no}`}>{pickOptions(cur)}</select>
                    <div className="small muted">Its name, price and hours are taken from the new choice when you save.</div></details>
                </>);
              }
              if (!(canIssueHere || canReturn || canSerial || canWithdraw || canRemove)) return <span><ItemLink id={l.item_id} ok={!!p.itemLinks}>{l.description}</ItemLink></span>;
              return (<>
                <Popup id={`line-${l.id}`} title={`Line ${l.line_no}: ${l.description}`} label={l.description} className="linkbtn">
                  {l.item_id && p.itemLinks && <p className="small" style={{ marginTop: 0 }}><ItemLink id={l.item_id}>Open the item profile</ItemLink></p>}
                  <p className="small muted" style={{ marginTop: 0 }}><Status s={l.approval_status} /> {l.line_type === "outside" ? "outside work" : service ? "service item" : l.line_type}{l.technician_name ? ` · ${l.technician_name}` : ""}{l.item_id && !service && isJob ? ` · issued ${D(l.issued_qty).toString()} of ${D(l.qty).toString()}` : ""}</p>
                                    {p.sourcing?.lines[l.id] && <p className="flash warn small">Not in stock here: {p.sourcing.lines[l.id].short} short. <a href={`#source-${l.id}`}>{p.sourcing.lines[l.id].status ? "See where the part is" : "Find the part in another branch or order it"}</a></p>}
                  {canIssueHere && <form action={issueAction} className="row" style={{ marginTop: 8, alignItems: "flex-end" }}><input type="hidden" name="job_id" value={p.owner.id} /><input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="request_key" value={crypto.randomUUID()} />
                    <div className="field"><label>Issue from the store (qty)</label><input name="qty" defaultValue={D(l.qty).minus(l.issued_qty).toString()} /></div><button className="btn shrink">Issue</button></form>}
                  {canReturn && <form action={returnToStoreAction} className="row" style={{ marginTop: 8, alignItems: "flex-end" }}><input type="hidden" name="job_id" value={p.owner.id} /><input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="$back" value={`${p.back}#lines`} /><input type="hidden" name="request_key" value={crypto.randomUUID()} />
                    <div className="field"><label>Return to the store (qty)</label><input name="qty" defaultValue={D(l.issued_qty).toString()} /></div><button className="btn ghost shrink">Return to store</button></form>}
                  {canSerial && <form action={serialAction} className="row" style={{ marginTop: 8, alignItems: "flex-end" }}><input type="hidden" name="job_id" value={p.owner.id} /><input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="$back" value={`${p.back}#lines`} />
                    <div className="field"><label>{l.item_category === "tyres" ? "Tyre serial" : "Battery serial"}</label><input name="serial_no" /></div><button className="btn shrink">Save serial</button></form>}
                  {canWithdraw && <details style={{ marginTop: 10 }}><summary className="small">Customer withdrew this work</summary>
                    <form action={withdrawLineAction}><input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="$back" value={`${p.back}#lines`} />
                      <p className="small muted">The line is not done or billed and is saved as deferred work on the car. Return any issued parts to the store first.</p>
                      <div className="field"><label>Reason</label><input name="reason" required minLength={3} placeholder="For example: customer will do it later" /></div>
                      <button className="btn red">Withdraw this line</button></form></details>}
                  {canRemove && <form action={removeLineAction} style={{ marginTop: 10 }}><input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="$back" value={p.back} /><button className="btn ghost">Remove this line</button></form>}
                </Popup>{l.item_id && p.itemLinks && <> <ItemLink id={l.item_id}><span aria-hidden>↗</span><span className="vh">Open the item profile</span></ItemLink></>}</>
              );
            })()}<ItemTag t={p.tags ? tagOf(p.tags, l) : undefined} />
              <div className="small muted">{service ? "service item" : l.line_type === "outside" ? "outside work" : l.line_type}{l.bundle_group ? ` · from ${bundleName(l.bundle_id)}` : ""}{l.standard_hours ? ` · std ${D(l.standard_hours).toFixed(2)} h` : ""}</div>
              {p.poStatus?.[l.id]?.length ? <div className="linepo">{p.poStatus[l.id].map((x, i) => <PoPill key={`${x.poId}-${i}`} p={x} link={!!p.poLink} />)}</div> : null}
              {l.extra_work && <span className="pill violet">Extra work{l.approval_status === "pending" ? ": waiting for the customer" : l.approval_status === "approved" ? ": customer approved" : ""}</span>}
              {l.below_margin && <span className="pill red">Needs manager approval: price below allowed level</span>}</td>
            <td className="small">{ed ? concernPick(`ln.${l.id}.for_request`, "save-quote", l.for_request ?? "", false) : (l.for_request ?? <span className="muted">Not linked</span>)}</td>
            <td className="num">{ed ? <input form="save-quote" data-f="qty" name={`ln.${l.id}.qty`} defaultValue={D(l.qty).toString()} inputMode="decimal" aria-label="Quantity or hours" style={{ width: 70, minWidth: 60 }} /> : D(l.qty).toString()}</td>
            {p.canSeePrices && <td className="num">{ed && (p.priceEdit || l.line_type === "outside") && "unit_price" in l ? <input form="save-quote" data-f="price" name={`ln.${l.id}.unit_price`} defaultValue={D(l.unit_price).toFixed(2)} inputMode="decimal" aria-label="Unit price" style={{ width: 90, minWidth: 70 }} /> : <Money v={l.unit_price} />}</td>}
            {p.canSeePrices && <td className="num ld">{ed && p.discountEdit && "discount_amount" in l ? <input form="save-quote" data-f="disc" name={`ln.${l.id}.discount_amount`} defaultValue={D(l.discount_amount).toFixed(2)} inputMode="decimal" aria-label="Discount" style={{ width: 80, minWidth: 60 }} /> : "discount_amount" in l ? <Money v={l.discount_amount} /> : "—"}</td>}
            {p.canSeePrices && <td className="num">{"unit_price" in l ? <span className="num" data-lt="">{fmtAED(D(l.qty).mul(l.unit_price ?? 0).minus(l.discount_amount ?? 0).toFixed(2))}</span> : "—"}</td>}
            <td><Status s={l.approval_status} /></td>
            <td className="small ld">{service ? <span className="muted">service, not from the store</span> : l.item_id && l.approval_status !== "deferred" ? (isJob ? <>
              {l.committed_qty !== null && l.committed_qty !== undefined && <div>committed {D(l.committed_qty).toString()}{D(l.back_ordered ?? 0).gt(0) && !p.sourcing?.lines[l.id] && <span className="pill amber"> back-ordered {D(l.back_ordered).toString()}</span>}</div>}
              {p.sourcing?.lines[l.id] && <SourcePopup l={l} s={p.sourcing.lines[l.id]} all={p.sourcing} back={p.back} />}
              <div>issued {D(l.issued_qty).toString()} of {D(l.qty).toString()}</div>
              {l.serial_nos && <div>serial {l.serial_nos}</div>}</> : <>{D(l.free_here ?? 0).gte(l.qty) ? <span className="pill green">in stock here</span> : <span className="pill amber">short here</span>}<div className="muted">committed when the job card is created</div></>)
            : <span className="muted">—</span>}</td>
            {isJob && <td className="small">{p.techCells?.[l.id] ?? l.technician_name ?? (l.line_type === "labour" && p.open && l.approval_status === "approved" ? <span className="muted">{partsWaiting ? "after the parts are issued" : "not assigned"}</span> : "")}</td>}
            <td style={{ whiteSpace: "nowrap" }}>
              {/* UAT, 3 Dec: a line added by mistake comes off with one tap, while the customer has not approved it. */}
              {p.canEdit && p.open && l.approval_status === "pending" && !D(l.issued_qty ?? 0).gt(0) && (
                <form action={removeLineAction} data-keep-place data-carry="save-quote" style={{ margin: 0 }}><input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="$back" value={`${p.back}#lines`} />
                  <ConfirmButton className="iconbtn" message={`Remove line ${l.line_no}: ${l.description}?`}><span aria-hidden>✕</span><span className="vh">Remove line {l.line_no}</span></ConfirmButton></form>)}
              </td>
          </tr>
          );
        })}
        {!p.lines.length && !(p.canEdit && p.open) && <tr><td colSpan={11} className="muted">No work added yet.</td></tr>}
        {p.canEdit && p.open && (
          <tr className="newline" id="new-line" data-scan-scope data-live="" data-skip="" data-qty="0" data-price="0" data-disc="0" data-rate="0">
            <td className="muted">+</td>
            <td><div className="picker"><select form="new-line-form" name="pick" data-f="pick" required defaultValue="" aria-label="Work or part">
                <option value="" disabled>Pick the work or part…</option>
                {pickOptions()}
              </select>
              <AutoAddPick form="new-line-form" /></div>
              {/* Regression found 3 Dec: a part or service not on the list is added right here and put on the line. */}
              {(p.quick?.services || p.quick?.items) && <div style={{ display: "flex", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                {p.quick?.services && <QuickAdd spec={p.quick.services} target="pick" prefix="svc:" label="+ New service" />}
                {p.quick?.items && <QuickAdd spec={p.quick.items} target="pick" prefix="item:" label="+ New part" />}</div>}
              {/* Shown only for outside work, and the scanner only when asked for (UAT, 3 Dec: less on the screen). */}
              <input form="new-line-form" name="description" placeholder="Description of the outside work" aria-label="Description" style={{ marginTop: 4 }} hidden />
              <details className="scanmore"><summary className="small">Scan a barcode</summary><ScanBox select="pick" label="Scan a part barcode" /></details></td>
            <td>{concernPick("for_request", "new-line-form", undefined, true)}</td>
            <td className="num"><input form="new-line-form" name="qty" data-f="qty" placeholder="1 or std h" inputMode="decimal" aria-label="Quantity or hours" style={{ width: 70, minWidth: 60 }} /></td>
            {p.canSeePrices && <td className="num"><input form="new-line-form" name="unit_price" data-f="price" placeholder={p.priceEdit ? "list price" : "outside only"} inputMode="decimal" aria-label="Unit price" style={{ width: 90, minWidth: 70 }} /></td>}
            {p.canSeePrices && <td className="num ld">{p.discountEdit ? <input form="new-line-form" name="discount_amount" data-f="disc" placeholder="0.00" inputMode="decimal" aria-label="Discount" style={{ width: 80, minWidth: 60 }} /> : null}</td>}
            {p.canSeePrices && <td className="num"><span data-lt="">—</span></td>}
            <td className="small muted">{isJob ? "Extra work: goes to the customer for approval" : ""}</td><td className="ld" />{isJob && <td />}
            <td><form id="new-line-form" action={addPickedLineAction} data-carry="save-quote">{hidden}{key()}</form></td>
          </tr>
        )}</tbody>
        {p.canSeePrices && p.lines.some((l) => !l.removed) && <tfoot><tr className="livesum"><td colSpan={12} style={{ textAlign: "right" }}>
          {/* UAT, 3 Dec: the totals follow what is typed in the lines, before Save. Declined and deferred work is left out. */}
          {/* Codex UAT, 3 Dec: this follows the lines as typed; the quotation's saved total is shown in its own card. */}
          Work above (as typed): before VAT <b data-sum="taxable">{fmtAED(sumOf(p.lines).taxable)}</b> · VAT <b data-sum="vat">{fmtAED(sumOf(p.lines).vat)}</b> · Total AED <b data-sum="total">{fmtAED(sumOf(p.lines).total)}</b></td></tr></tfoot>}
      </table></div>
      {p.save}
      {p.canEdit && p.open && groups.some((x) => x.removable) && (
        <div className="small" style={{ marginTop: 8, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <span className="muted">Bundles added:</span>
          {groups.filter((x) => x.removable).map((x) => (
            <form key={x.g} action={removeBundleAction} className="shrink"><input type="hidden" name="bundle_group" value={x.g} /><input type="hidden" name="$back" value={p.back} />
              <button className="btn ghost sm" title={`Removes the ${x.lines.length} lines of this bundle. To drop only some of them, use Remove on those lines.`}>Remove {x.name} ({x.lines.length} lines)</button></form>
          ))}
        </div>
      )}
      {p.canEdit && p.open && !!p.m.bundles?.length && (
        <details className="bundles">
          <summary><h3 style={{ display: "inline" }}>{isJob ? "Add a whole service package as extra work" : "Or add a whole service in one tap"}</h3></summary>
          <div className="bundle-grid">
            {p.m.bundles.slice(0, 6).map((b) => (
              <form key={b.id} action={addBundleAction} className={`bundle${b.match ? " match" : ""}`}>{hidden}{key()}<input type="hidden" name="bundle_id" value={b.id} />{isJob && p.reports?.length === 1 && <input type="hidden" name="report_id" value={p.reports[0].id} />}
                <div className="row bh">{b.match ? <span className="pill green">Fits this car</span> : !String(b.for_vehicles ?? "").trim() ? <span className="pill">Any car</span> : <span className="pill amber" title={`Made for: ${b.for_vehicles}`}>Fit not checked</span>}<span className="small muted">{b.labour_lines} labour · {b.part_lines} parts</span></div>
                <b>{b.name_en}</b>
                <div className="small muted">{b.lines.map((l: Row) => l.service_name ?? `${D(l.qty).toString()} × ${l.item_name}`).join(", ")}</div>
                <div className="row bf">{p.canSeePrices ? <b><Money v={b.price} /></b> : <span />}<button className="btn sm">{isJob ? "Add as extra work" : "Add bundle"}</button></div>
              </form>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/** The purchase order raised for a job's part, shown and moved on inside the job card's popup (UAT, 4 Dec). */
function PoHere({ l, s, po, all, back }: { l: Row; s: LineSourcing; po: NonNullable<LineSourcing["po"]>; all: NonNullable<Parameters<typeof WorkLines>[0]["sourcing"]>; back: string }) {
  const hidden = <><input type="hidden" name="po_id" value={po.id} /><input type="hidden" name="$back" value={back} /></>;
  return (
    <div className="card" style={{ margin: "8px 0", padding: 12 }}>
      <div className="row" style={{ alignItems: "center" }}><b>{po.docNo}</b> <Status s={po.status} />{po.supplier && <span className="small muted">{po.supplier}</span>}</div>
      <p className="small" style={{ margin: "6px 0" }}>{s.partNo} · {l.description} · qty {po.qty}{po.unitPrice ? ` · AED ${po.unitPrice} each (excl. VAT)` : ""}</p>
      {["draft", "rejected"].includes(po.status) && all.canOrder && po.lineId && (
        <form action={poSaveOrderAction}>{hidden}
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div className="field"><label>Quantity</label><input name={`ln.${po.lineId}.qty`} defaultValue={po.qty} inputMode="decimal" /></div>
            {all.seeCost && <div className="field"><label>Unit cost AED (excl. VAT)</label><input name={`ln.${po.lineId}.unit_price`} defaultValue={po.unitPrice ?? ""} inputMode="decimal" required /></div>}
            <div className="shrink"><button className="btn green">Save the order</button></div>
          </div></form>)}
      {["approved", "sent", "partly_received"].includes(po.status) && all.canReceive && po.lineId && D(po.toReceive).gt(0) && (
        <form action={poStepAction}>{hidden}<input type="hidden" name="request_key" value={crypto.randomUUID()} />
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div className="field"><label>Received qty</label><input name={`qty[${po.lineId}]`} defaultValue={po.toReceive} inputMode="decimal" /></div>
            <div className="field"><label>Supplier delivery note</label><input name="delivery_note" /></div>
            <div className="shrink"><button className="btn green" name="step" value="receive">Part arrived: receive it</button></div>
          </div>
          <p className="small muted">It goes into stock and is kept for this job; then issue it from the line.</p></form>)}
    </div>
  );
}

/** Out of stock on the job card: other branches that have the part (transfer request), or a purchase order. */
function SourcePopup({ l, s, all, back }: { l: Row; s: LineSourcing; all: NonNullable<Parameters<typeof WorkLines>[0]["sourcing"]>; back: string }) {
  const ret = `${back}#lines`;
  const hidden = <><input type="hidden" name="line_id" value={l.id} /><input type="hidden" name="$back" value={ret} /></>;
  const limit = all.limit ? `AED ${all.limit.toLocaleString("en-US")}` : null;
  return (
    <Popup id={`source-${l.id}`} wide title={`Not in stock: ${s.partNo} · ${l.description}`} label={s.status ? "Part on its way" : `Out of stock (${s.short} short): find it`} className={s.status ? "btn ghost sm" : "btn amber sm"}>
      {s.status ? (
        <>
          <p><b>{s.status}.</b></p>
          {/* UAT, 4 Dec: the purchase order is finished here, on the job card: price and save it, then receive the part. */}
          {s.po && <PoHere l={l} s={s} po={s.po} all={all} back={ret} />}
          {s.sourceId && <p className="small"><Link href={s.sourceType === "transfer" ? `/stock/transfers/${s.sourceId}` : `/purchasing/${s.sourceId}`}>{s.po ? `See the full order ${s.sourceRef}` : `Open ${s.sourceRef}`}</Link></p>}
          <p className="small muted">When the part is received at this branch it is kept for this job. Then issue it from this line, and assign the technician.</p>
        </>
      ) : (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>This branch needs {s.short} more. Technicians are assigned once the part is here and issued.</p>
          <h3>1. Another branch</h3>
          {s.elsewhere.length ? (
            <table><thead><tr><th>Branch</th><th className="num">Free stock</th><th></th></tr></thead><tbody>
              {s.elsewhere.map((b) => <tr key={b.branch_id}><td>{b.code} · {b.name}</td><td className="num">{D(b.free).toString()}</td>
                <td>{all.canTransfer ? <form action={requestPartFromBranchAction}>{hidden}<input type="hidden" name="from_branch_id" value={b.branch_id} /><button className="btn green sm">Request transfer from {b.code}</button></form> : <span className="small muted">A branch user asks for it</span>}</td></tr>)}
            </tbody></table>
          ) : <p className="small">No other branch has it free.</p>}
          <p className="small muted">That branch is notified, picks the part and sends it. It is received here and kept for this job.</p>
          <h3>2. {s.elsewhere.length ? "Or buy it from a supplier" : "Buy it from a supplier"}</h3>
          {all.canOrder ? (
            <form action={orderPartAction}>{hidden}
              <div className="row">
                <div className="field"><label>Supplier</label><select name="supplier_id" required defaultValue={s.supplierId ?? ""}><option value="" disabled>Choose the supplier…</option>{all.suppliers.map((x) => <option key={x.id} value={x.id}>{x.name_en}</option>)}</select></div>
                {all.seeCost && <div className="field"><label>Unit cost AED (excl. VAT)</label><input name="unit_price" inputMode="decimal" defaultValue={s.unitCost ?? ""} /></div>}
                <div className="field"><label>Expected delivery</label><input type="date" name="delivery_date" /></div>
              </div>
              <p className="small muted">{limit ? `An order above ${limit} (incl. VAT) goes to head office (Procurement) for approval first. At or below ${limit} the branch orders it directly.` : "The order follows the purchase approval rules."}</p>
              <button className="btn green">Raise purchase order for {s.short}</button>
            </form>
          ) : <p className="small muted">A branch user or Procurement raises the purchase order.</p>}
        </>
      )}
    </Popup>
  );
}

export function QuotationPanel(p: {
  /** Brand and item group of each part line (client list, 4 Dec). */
  tags?: Record<string, ItemTagT>;
  enquiryId: string; back: string; origin: string; quotations: Row[]; quotationLines: Row[]; lines: Row[]; canEdit: boolean; canSeePrices: boolean;
  discountEdit: boolean; open: boolean; isJob: boolean;
  /** Client, 7 Dec: a part's name links to its item profile (users who can see stock). */
  itemLinks?: boolean;
  /** Recording the customer's answer stays possible after the job is Ready, so leftover extra work can be declined. */
  canAnswer?: boolean;
  /** The Save form is shown under the line table instead (SaveQuoteForm). */
  saveBelowLines?: boolean;
  /** The work lines are on the same screen, so the quotation does not list them again. */
  linesShown?: boolean;
}) {
  const q = p.quotations[0];
  return (
    <div className="card" id="quote">
      <h2>Quotation</h2>
      {q ? (
        <>
          <div className="row" style={{ alignItems: "center" }}>
            <div><b>{q.doc_no}</b> <Status s={q.status} /> <span className="muted small">valid until {q.valid_until.split("-").reverse().join("/")}</span>
</div>
            {p.canSeePrices && <div className="right">{q.status === "draft" && D(q.grand_total ?? 0).isZero() ? <span className="muted">Not saved yet: press Save quotation · </span> : <span className="muted">Saved quotation: </span>}Taxable <Money v={q.taxable_total} /> · VAT <Money v={q.vat_total} /> · <b>Total AED <Money v={q.grand_total} /></b> · approved <Money v={q.approved_total} /></div>}
          </div>
          {q.internal_approval_reason && <div className="flash warn" style={{ marginTop: 8 }}>{q.internal_approval_reason}</div>}
          {/* On the job card the work is listed once, in Job lines (UAT, 2 Dec: it showed twice); the quotation shows its totals. */}
          {p.canSeePrices && !p.isJob && !p.linesShown && (
            <table style={{ marginTop: 8 }}>
              <thead><tr><th>#</th><th>Line</th><th className="num">Qty</th><th className="num">Amount</th><th className="num">Discount</th><th className="num">Taxable</th><th className="num">VAT</th><th className="num">Total</th><th>Customer</th></tr></thead>
              <tbody>{p.quotationLines.map((l) => (
                <tr key={l.id}><td>{l.line_no}</td><td><ItemLink id={p.lines.find((x) => x.id === l.job_line_id)?.item_id} ok={!!p.itemLinks}>{l.description}</ItemLink><ItemTag t={p.tags ? tagOf(p.tags, l) : undefined} /></td><td className="num">{D(l.qty).toString()}</td><td className="num"><Money v={l.gross_amount} /></td>
                  <td className="num">{"line_discount" in l ? <Money v={D(l.line_discount).plus(l.doc_discount_share).toFixed(2)} /> : "—"}</td>
                  <td className="num"><Money v={l.taxable_amount} /></td><td className="num"><Money v={l.vat_amount} /></td><td className="num"><Money v={l.line_total} /></td>
                  <td><Status s={l.decision} /> <span className="small muted">{({ whatsapp_link: "customer link", whatsapp_reply: "WhatsApp reply", in_person: "in person" } as Record<string, string>)[l.decision_channel] ?? l.decision_channel ?? ""}</span></td></tr>
              ))}</tbody>
            </table>
          )}
          {p.canEdit && ["ready_to_send", "sent"].includes(q.status) && (
            // Sent with the green next-step button at the bottom (UAT, 2 Dec: the same button was here twice).
            <form action={sendQuotationAction} id="send-quote" style={{ marginTop: 10 }}>
              <input type="hidden" name="quotation_id" value={q.id} /><input type="hidden" name="$back" value={p.back} /><input type="hidden" name="$origin" value={p.origin} />
              <input type="hidden" name="doc_no" value={q.doc_no} /><input type="hidden" name="amount" value={q.grand_total ?? ""} />
              {(q.status === "sent" || !p.linesShown) && <button className={p.linesShown ? "btn ghost sm" : "btn wa"}>{q.status === "sent" ? "Prepare the approval message again" : "Prepare approval message"}</button>}
              {q.public_token && <span className="small muted"> Customer link: <a href={`/q/${q.public_token}`} target="_blank">/q/…{q.public_token.slice(-6)}</a></span>}
              <div className="small muted">You send the message yourself from WhatsApp; nothing is sent automatically.</div>
            </form>
          )}
          {(p.canAnswer ?? p.canEdit) && ["ready_to_send", "sent"].includes(q.status) && (<div className="popbtns">
            <Popup id="record-answer" noButton={p.linesShown} wide title="Record the customer's answer" label={q.status === "sent" ? "Record the customer's answer" : "Customer is here: record their answer"} className={q.status === "sent" ? "btn green sm" : "btn ghost sm"}>
            <form action={staffDecisionAction}>
              <p className="small muted">Use this when the customer answered in person, by phone, by email or as a WhatsApp reply.{q.status !== "sent" && " You do not need to send the WhatsApp message first."}</p>
              <input type="hidden" name="quotation_id" value={q.id} /><input type="hidden" name="$back" value={p.back} />
              {p.quotationLines.filter((l) => l.decision === "pending").length > 1 && <BulkSet kind="radio" prefix="d_" testId="bulk-answer" title="Every line:" buttons={[{ label: "Approve all", value: "approved" }, { label: "Decline all", value: "declined" }]} />}
              <table><tbody>{p.quotationLines.filter((l) => l.decision === "pending").map((l) => (
                <tr key={l.id}><td><ItemLink id={p.lines.find((x) => x.id === l.job_line_id)?.item_id} ok={!!p.itemLinks}>{l.description}</ItemLink></td><td style={{ whiteSpace: "nowrap" }}>
                  {/* Nothing chosen to start with (UAT, 3 Dec): each line needs the customer's answer. */}
                  <label className="inline"><input type="radio" name={`d_${l.id}`} value="approved" required data-amount={String(l.line_total ?? 0)} /> Approve</label>{"  "}
                  <label className="inline"><input type="radio" name={`d_${l.id}`} value="declined" required data-amount={String(l.line_total ?? 0)} /> Decline</label></td></tr>
              ))}</tbody></table>
              <div className="row"><div className="field"><label>How they answered</label><select name="channel"><option value="in_person">In person</option><option value="phone">Phone</option><option value="email">Email</option><option value="whatsapp_reply">WhatsApp reply</option></select></div>
                <div className="field"><label>Note (needed for phone or WhatsApp reply)</label><input name="note" /></div><button className="btn green shrink">Record answer</button></div>
              <AnswerTally />
              <p className="small muted">If the customer approved through the link, there is nothing to do here: the answer appears on its own. If they replied YES in WhatsApp instead, choose WhatsApp reply and paste what they wrote into the note.</p>
            </form>
            </Popup></div>
          )}
        </>
      ) : <p className="muted">No quotation yet.</p>}
      {!p.saveBelowLines && p.canEdit && p.open && p.lines.some((l) => l.approval_status === "pending") && (
        <SaveQuoteForm enquiryId={p.enquiryId} back={p.back} discountEdit={p.discountEdit} isJob={p.isJob} q={q} />
      )}
    </div>
  );
}

/** Whether the Save quotation bar belongs under the lines: there is work not yet on a quotation. */
export function needsSave(canEdit: boolean, open: boolean, lines: Row[]) {
  return canEdit && open && lines.some((l) => l.approval_status === "pending");
}

/**
 * Save quotation (or the next revision), under the line items it saves (UAT, 2 Dec: at the top it confused users).
 * An empty draft made by Create quotation is saved as that quotation, not as a new revision.
 */
export function SaveQuoteForm(p: { enquiryId: string; back: string; discountEdit: boolean; isJob: boolean; q?: Row | null; next?: React.ReactNode; saved?: boolean }) {
  // One Save (UAT, 2 Dec): when the last quotation was already sent or answered, saving makes the next revision by
  // itself; there is no separate "Save new revision" button. Once saved, the same spot shows the next step.
  const label = p.isJob && p.q && p.q.status !== "draft" ? "Save and quote the extra work" : "Save quotation";
  const revises = !!p.q && p.q.status !== "draft";
  const note = <>{revises ? `${p.q!.doc_no} ${["ready_to_send", "pending_internal_approval"].includes(p.q!.status) ? "is already saved" : "was already sent"}, so saving makes the next revision. ` : ""}Check every line above first. A discount above your limit, or a price below the minimum margin, goes to the branch manager before it can be sent.
    {p.isJob ? " Parts for extra work are committed when the customer approves it." : " Parts are committed when the job card is created from the approved quotation."}</>;
  return (
    <form action={saveQuotationAction} className="savebar sticky" id="save-quote">
      <StickyGuard bar="save-quote" first="#lines table.linetable tbody tr" />
      <input type="hidden" name="enquiry_id" value={p.enquiryId} /><input type="hidden" name="$back" value={p.back} />
      {/* Third UAT report, 3 Dec: the bar stays low so it does not cover the lines at 1280 × 720; the rarely changed
          overall discount and validity open on request, and the buttons wrap on a narrow screen. */}
      <div className="row savebar-row">
        <details className="savemore"><summary>{p.discountEdit ? "Overall discount and validity" : "Validity"}</summary>
          <div className="row" style={{ flexWrap: "wrap", marginTop: 6 }}>
            {p.discountEdit && <div className="field"><label>Overall discount (AED)</label><input name="doc_discount" placeholder="0.00" inputMode="decimal" /></div>}
            <div className="field"><label>Valid for (days)</label><input name="valid_days" placeholder="from settings" inputMode="numeric" /></div>
          </div></details>
        <SaveSwitch form="save-quote" saved={!!p.next && !!p.saved} save={<button className="btn green">{label}</button>} next={p.next} saveNote={note}
          nextNote={p.q ? `${p.q.doc_no} is saved. Change a line above and this button turns back into Save.` : undefined} />
      </div>
    </form>
  );
}

/** True when the saved quotation still matches every line waiting for an answer (nothing changed since the save). */
export function quoteIsCurrent(lines: Row[], quoteLines: Row[]) {
  const pending = lines.filter((l) => l.approval_status === "pending" && !l.removed);
  if (!pending.length) return false;
  return pending.every((l) => {
    const ql = quoteLines.find((x) => x.job_line_id === l.id);
    return !!ql && Number(ql.qty) === Number(l.qty) && Number(ql.unit_price) === Number(l.unit_price) && Number(ql.line_discount ?? 0) === Number(l.discount_amount ?? 0);
  });
}
