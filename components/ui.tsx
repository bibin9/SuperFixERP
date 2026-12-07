import Link from "next/link";
import { Fragment } from "react";
import { fmtAED } from "@/lib/money";
import { STATUS_LABEL } from "@/lib/services/jobs";
import { splitLinked, type TextLinks } from "@/lib/linked-text";

export function Flash({ sp }: { sp: Record<string, string | string[] | undefined> }) {
  const ok = typeof sp.ok === "string" ? sp.ok : null;
  const err = typeof sp.err === "string" ? sp.err : null;
  return (
    <>
      {ok && <div className="flash ok">{ok}{/* Client, 7 Dec: a link to the party's or the item's profile after saving. */}
        {typeof sp.cust === "string" && /^[0-9a-f-]{36}$/.test(sp.cust) && <> · <a href={`/customers/${sp.cust}`}>Open customer profile</a></>}
        {typeof sp.supp === "string" && /^[0-9a-f-]{36}$/.test(sp.supp) && <> · <a href={`/purchasing/suppliers/${sp.supp}`}>Open vendor profile</a></>}
        {typeof sp.item === "string" && /^[0-9a-f-]{36}$/.test(sp.item) && <> · <a href={`/stock/items/${sp.item}`}>Open item profile</a></>}</div>}
      {err && <div className="flash err">{err}</div>}
    </>
  );
}

export function Money({ v }: { v: string | number | null | undefined }) {
  if (v === undefined) return <span className="muted">hidden</span>;
  return <span className="num">{fmtAED(v)}</span>;
}

const STATUS_COLOR: Record<string, string> = {
  booked: "", quoted: "amber", approved: "green", prepared: "amber", sent_manually: "green", awaiting_parts: "amber", in_progress: "violet",
  quality_check: "violet", ready: "green", delivered: "green", invoiced: "grey", closed: "grey", cancelled: "red",
  sent: "amber", ready_to_send: "", draft: "grey", pending_internal_approval: "amber", partly_approved: "green", declined: "red", expired: "grey", superseded: "grey",
  open: "amber", converted: "green", quotation_created: "violet", job_card_created: "green", lost: "red", pending: "amber", rejected: "red", sent_back: "amber",
  pending_approval: "amber", posted: "green", held: "amber", cleared: "green", bounced: "red", submitted: "amber", signed_off: "green",
  settled: "green", overdue: "red", scheduled: "", on_the_way: "violet", completed: "green", no_show: "red", checked_in: "green", issued: "amber", finished: "green", loaded: "amber", active: "green", disposed: "grey",
  calculated: "amber", wps_created: "violet", paid: "green", left: "grey", present: "green", absent: "red", late: "amber", early_leave: "amber", missing_out: "amber",
  leave: "violet", off: "grey", holiday: "grey", worked_off_day: "violet", worked_holiday: "violet", not_in_yet: "", interview: "amber", offer: "violet", hired: "green", applied: "",
  // Client, 4 Dec: purchase order stages and bill payment status; a voucher replaced by a corrected one.
  pending_receipt: "amber", pending_billing: "violet", billed: "green", unpaid: "red", partly_paid: "amber", amended: "grey",
};

const WORDS: Record<string, string> = {
  part_for_job: "Part bought for a job", job_card_created: "Job card created", pending_internal_approval: "Waiting for manager", whatsapp: "WhatsApp", whatsapp_reply: "WhatsApp reply", whatsapp_link: "WhatsApp link", walk_in: "Walk-in", in_person: "In person",
  sms: "SMS", email: "Email", lpo: "LPO", vat: "VAT", trn: "TRN", job_no: "Job number", doc_no: "Document number", max_pct: "Maximum %",
  sent_manually: "Sent manually", wps_created: "WPS file created", missing_out: "No check-out", not_in_yet: "Not in yet", worked_off_day: "Worked on day off", worked_holiday: "Worked on holiday", early_leave: "Left early", rest_day: "Rest day", wps_card: "WPS card", iban: "IBAN", end_of_contract: "End of contract", job_card: "Job card", credit_note: "Credit note", purchase_order: "Purchase order",
  transfer: "Transfer order", stock_transfer: "Transfer order", voucher: "Voucher (before 17 Nov)", voucher_journal: "Journal voucher", voucher_payment: "Payment voucher",
  vehicle_run: "Vehicle run", no_show: "Did not come", drop_off: "Drop-off", rebook: "Booking moved", cancel_booking: "Booking cancelled",
  voucher_receipt: "Receipt voucher", voucher_contra: "Contra voucher", voucher_debit_note: "Debit note voucher", voucher_credit_note: "Credit note voucher",
};
/** Plain words for stored codes such as walk_in or whatsapp_reply. Free text is returned unchanged. */
export const label = (v: string | null | undefined) => {
  if (!v) return "";
  if (WORDS[v]) return WORDS[v];
  if (STATUS_LABEL[v]) return STATUS_LABEL[v];
  if (!/^[a-z]+(_[a-z]+)*$/.test(v)) return v;
  return v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()).replace(/\bwhatsapp\b/gi, "WhatsApp");
};

export function Status({ s, text }: { s: string; text?: string }) {
  const label = text ?? STATUS_LABEL[s] ?? WORDS[s] ?? s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  return <span className={`pill ${STATUS_COLOR[s] ?? ""}`}>{label}</span>;
}

/**
 * Enquiry stages in words (UAT walkthrough, 2 Dec): the enquiry ends at Quotation created; from there the
 * quotation carries the status (sent, approved, job card created).
 */
export const ENQUIRY_LABEL: Record<string, string> = {
  open: "Open", booked: "Open, booked", quoted: "Quotation created", approved: "Quotation approved", converted: "Job card created", lost: "Cancelled",
};
export function EnquiryStatus({ s }: { s: string }) {
  return <Status s={s === "quoted" ? "quotation_created" : s} text={ENQUIRY_LABEL[s]} />;
}

export const plate = (v: { registered_in?: string; plate_code?: string | null; plate_number?: string }) =>
  `${v.registered_in ?? ""} ${v.plate_code ?? ""} ${v.plate_number ?? ""}`.replace(/\s+/g, " ").trim();

/** A number plate drawn like a UAE/GCC plate: the code box in the emirate's or country's style, then the number. */
const PLATE_STYLE: Record<string, [string, string]> = {
  AUH: ["ad", ""], DXB: ["du", "DUBAI"], SHJ: ["sh", "SHJ"], AJM: ["aj", "AJMAN"], UAQ: ["aj", "UAQ"], RAK: ["aj", "RAK"], FUJ: ["aj", "FUJ"],
  KSA: ["ksa", "KSA"], OMN: ["om", "OMAN"], QAT: ["qa", "QATAR"], BHR: ["bh", "BAHRAIN"], KWT: ["kw", "KUWAIT"],
};
export function Plate({ v, lg }: { v: { registered_in?: string; plate_code?: string | null; plate_number?: string }; lg?: boolean }) {
  if (!v.plate_number) return <span className="muted">—</span>;
  const [cls, sub] = PLATE_STYLE[v.registered_in ?? ""] ?? ["", v.registered_in ?? ""];
  return (
    <span className={`plate ${cls}${lg ? " lg" : ""}`} title={plate(v)}>
      <span className="pc">{v.plate_code || (cls === "ad" ? "AD" : "")}{sub && <small>{sub}</small>}</span>
      <span className="pn">{v.plate_number}</span>
    </span>
  );
}

export const custName = (r: { customer_type?: string; title?: string | null; first_name?: string | null; last_name?: string | null; company_name?: string | null }) =>
  r.customer_type === "individual" ? [r.title, r.first_name, r.last_name].filter(Boolean).join(" ") : `M/s. ${r.company_name ?? ""}`;

/**
 * Client, 7 Dec: a customer's or an item's name, wherever it is shown, is a link to that profile (which has the Edit option).
 * `ok` is false for a user who cannot open the profile (e.g. a technician): the name then stays plain text.
 */
export function CustLink({ id, ok = true, children }: { id?: string | null; ok?: boolean; children: React.ReactNode }) {
  return id && ok ? <Link className="plink" href={`/customers/${id}`} title="Open the customer profile">{children}</Link> : <>{children}</>;
}
export function ItemLink({ id, ok = true, children }: { id?: string | null; ok?: boolean; children: React.ReactNode }) {
  return id && ok ? <Link className="plink" href={`/stock/items/${id}`} title="Open the item profile">{children}</Link> : <>{children}</>;
}

export function SuppLink({ id, ok = true, children }: { id?: string | null; ok?: boolean; children: React.ReactNode }) {
  return id && ok ? <Link className="plink" href={`/purchasing/suppliers/${id}`} title="Open the supplier profile">{children}</Link> : <>{children}</>;
}

export function PageHead({ title, sub, children }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="row" style={{ alignItems: "center", marginBottom: 14 }}>
      <div>
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      <div className="shrink ph-actions" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>{children}</div>
    </div>
  );
}

export const dt = (v: string | Date | null | undefined) =>
  v ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(v)) : "";
export const d = (v: string | null | undefined) => (v ? v.split("-").reverse().join("/") : "");

export { Link };

/** Client, 7 Dec: document and part numbers inside a text (narration, history, next step) open their own screen. */
export function LinkedText({ text, links }: { text: string | null | undefined; links?: TextLinks | null }) {
  if (!text) return <>{text ?? ""}</>;
  if (!links) return <>{text}</>;
  return <>{splitLinked(text, links).map((p, i) => (p.href ? <Link key={i} className="plink" href={p.href}>{p.t}</Link> : <Fragment key={i}>{p.t}</Fragment>))}</>;
}

/** Client, 7 Dec: a note that starts with a customer's or supplier's name ("AGMC Parts · qty 1"): the name opens the profile. */
export function PartyNote({ note, party }: { note: string | null | undefined; party?: { text: string; href: string } | null }) {
  if (!note) return <>{note ?? ""}</>;
  const at = party ? note.indexOf(party.text) : -1;
  if (!party || at < 0) return <>{note}</>;
  return <>{note.slice(0, at)}<Link className="plink" href={party.href}>{party.text}</Link>{note.slice(at + party.text.length)}</>;
}

/** Client, 7 Dec: a typed name (who received the car, who signed): when it is the customer's own name, it opens the profile. */
export function SignedName({ name, c, ok }: { name: string | null | undefined; c: Parameters<typeof custName>[0] & { customer_id?: string | null }; ok: boolean }) {
  const n = String(name ?? "").trim().toLowerCase(), full = custName(c).toLowerCase();
  const same = !!n && (full === n || full.endsWith(` ${n}`) || full.replace(/^m\/s\. /, "") === n);
  return same ? <CustLink id={c.customer_id} ok={ok}>{name}</CustLink> : <>{name ?? ""}</>;
}
