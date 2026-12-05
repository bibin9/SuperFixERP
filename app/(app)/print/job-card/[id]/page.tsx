import { PdfButton } from "@/components/PdfButton";
import { requireCtx } from "@/lib/session";
import { jobCardPrint } from "@/lib/services/print";
import { displayName } from "@/lib/services/customers";
import { requestsOf } from "@/lib/services/quote-flow";
import { ZONES, KINDS, type Mark } from "@/lib/checkin";
import { Bi, BiText, PrintHead, PrintPage, PrintTerms } from "@/components/PrintDoc";
import { PrintButton } from "@/components/PrintButton";
import { Link, d, dt } from "@/components/ui";
import { D } from "@/lib/money";
import { ItemTag } from "@/components/ItemTag";
import { tagOf } from "@/lib/services/item-tags";
import type { PrintLang } from "@/lib/print-text";

const day = (v: unknown) => d(typeof v === "string" ? v : (v as Date | null)?.toISOString?.().slice(0, 10));
const JOB_TYPES: Record<string, string> = { service: "Service", repair: "Repair", warranty_comeback: "Warranty comeback", internal: "Internal", recovery: "Recovery", quick: "Quick job" };

/** The car's top view with the damage marked at check-in, drawn for paper (no colour needed: the kind is lettered too). */
function DamageDiagram({ marks, lang }: { marks: Mark[]; lang: PrintLang }) {
  const kindOf = (z: string) => marks.find((m) => m.z === z)?.k;
  const centre = (p: string) => { const n = p.match(/-?\d+/g)!.map(Number); return { x: n[0] + n[2] / 2, y: n[1] + n[3] / 2 }; };
  return (
    <div className="jc-dmg">
      <svg className="cardiag" viewBox="0 0 320 344" role="img" aria-label="Car diagram, top view, with the damage marked at check-in">
        {ZONES.map(([id, label, path]) => {
          const k = kindOf(id); const c = centre(path);
          return <g key={id}><path d={path} className={`zone${k ? ` hit ${k}` : ""}`}><title>{label}</title></path>
            {k && <text x={c.x} y={c.y + 5} textAnchor="middle" fontSize="15" fontWeight="700" fill="#111">{k === "scratch" ? "S" : k === "dent" ? "D" : "B"}</text>}</g>;
        })}
        <text x="160" y="342" textAnchor="middle" fontSize="11" fill="#5b6779">front ↑</text>
      </svg>
      <div className="dmg-legend small">{KINDS.map(([id, l]) => <span key={id}><i className={`sw ${id}`} />{id === "scratch" ? "S" : id === "dent" ? "D" : "B"} = {l}</span>)}</div>
      <div className="small" style={{ marginTop: 4 }}>{marks.length
        ? marks.map((m) => `${ZONES.find(([z]) => z === m.z)?.[1]} (${KINDS.find(([k]) => k === m.k)?.[1].toLowerCase()})`).join(", ")
        : <Bi k="noDamage" lang={lang} inline />}</div>
    </div>
  );
}

/** Fuel as eight boxes, the level filled in. */
function Fuel({ level, lang }: { level: number | null; lang: PrintLang }) {
  return (
    <div className="jc-fuel">
      <span className="small"><Bi k="empty" lang={lang} inline /></span>
      {Array.from({ length: 8 }, (_, i) => <i key={i} className={level != null && i < level ? "on" : ""} />)}
      <span className="small"><Bi k="full" lang={lang} inline /></span>
      <b style={{ marginLeft: 6 }}>{level != null ? `${level}/8` : "—"}</b>
    </div>
  );
}

/**
 * OT-08, redesigned (UAT, 2 Dec): the job card in a standard workshop layout. Customer, vehicle and job boxes at the
 * top, the customer's complaints, the approved work with the technician and a tick column, the check-in condition
 * (odometer, fuel, damage diagram, valuables), remarks lines, the terms and four signatures. One A4 page.
 */
export default async function JobCardPrint({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const { job: j, lines, amounts, techs, names, tags, setup: s } = await jobCardPrint(ctx, id);
  // Totals of the approved work; work still waiting for the customer is shown on its own (UAT, 3 Dec).
  const sum = (st: string, f: "taxable" | "vat" | "total") => lines.filter((l) => l.approval_status === st).reduce((t, l) => t.plus(amounts?.[l.id]?.[f] ?? 0), D(0));
  const pendingTotal = sum("pending", "total");
  const anyPart = lines.some((l) => !!l.part_no);
  const span = anyPart ? 8 : 7;
  const L = s.lang;
  const complaints = requestsOf(j.enquiry_asked && !String(j.enquiry_no ?? "").startsWith("LEGACY-") ? j.enquiry_asked : null, j.enquiry_complaints ?? j.complaints);
  const marks: Mark[] = Array.isArray(j.damage_marks) ? j.damage_marks : [];
  const draft = !j.checked_in_at;
  return (
    <>
      <div className="no-print row" style={{ marginBottom: 10 }}><PrintButton label="Print or save as PDF" /><PdfButton kind="job_card" id={id} /><Link className="btn ghost shrink" href={`/jobs/${id}`}>Back to the job card</Link></div>
      <PrintPage lang={L} className="jobcard-print">
        <PrintHead s={s} title="jobCard" meta={<>
          <div className="jc-no">{j.doc_no}</div>
          <div className="small"><Bi k="date" lang={L} inline /> {day(j.doc_date)}</div>
          {draft && <div className="jc-draft">DRAFT · car not checked in</div>}
        </>} />

        <div className="jc-boxes">
          <section>
            <h4><Bi k="customerDetails" lang={L} inline /></h4>
            <dl>
              <dt><Bi k="customer" lang={L} /></dt><dd>{displayName(j)}{j.customer_name_ar && L !== "en" && <div dir="rtl" lang="ar">{j.customer_name_ar}</div>}</dd>
              <dt><Bi k="mobile" lang={L} /></dt><dd>{j.mobile}</dd>
              {j.trn && <><dt><Bi k="trn" lang={L} /></dt><dd>{j.trn}</dd></>}
              {j.lpo_no && <><dt><Bi k="lpo" lang={L} /></dt><dd>{j.lpo_no}</dd></>}
            </dl>
          </section>
          <section>
            <h4><Bi k="vehicleDetails" lang={L} inline /></h4>
            <dl>
              <dt><Bi k="plate" lang={L} /></dt><dd className="jc-plate">{j.registered_in} {j.plate_code} {j.plate_number}</dd>
              <dt><Bi k="makeModel" lang={L} /></dt><dd>{j.make} {j.model} {j.model_year ?? ""}</dd>
              <dt><Bi k="vin" lang={L} /></dt><dd className="mono">{j.vin ?? "—"}</dd>
              <dt><Bi k="colour" lang={L} /></dt><dd>{j.colour ?? "—"}</dd>
            </dl>
          </section>
          <section>
            <h4><Bi k="jobDetails" lang={L} inline /></h4>
            <dl>
              <dt><Bi k="jobType" lang={L} /></dt><dd>{JOB_TYPES[j.job_type] ?? j.job_type}</dd>
              <dt><Bi k="advisor" lang={L} /></dt><dd>{j.advisor_name ?? "—"}</dd>
              <dt><Bi k="checkedIn" lang={L} /></dt><dd>{j.checked_in_at ? dt(j.checked_in_at) : "—"}</dd>
              <dt><Bi k="promised" lang={L} /></dt><dd>{j.promised_at ? dt(j.promised_at) : "—"}</dd>
              <dt><Bi k="enquiryRef" lang={L} /></dt><dd>{j.enquiry_no}{j.source_quote_no ? ` / ${j.source_quote_no}` : ""}</dd>
            </dl>
          </section>
        </div>

        <div className="jc-strip">
          <div><span className="k"><Bi k="odometer" lang={L} inline /></span> <b>{j.odometer_in != null ? Number(j.odometer_in).toLocaleString() : "________"}</b></div>
          <div><span className="k"><Bi k="fuel" lang={L} inline /></span> <Fuel level={j.fuel_level ?? null} lang={L} /></div>
          <div><span className="k"><Bi k="photos" lang={L} inline /></span> <b>{j.photo_count}</b></div>
        </div>

        <h3 className="jc-h"><Bi k="complaints" lang={L} inline /></h3>
        {complaints.length
          ? <ol className="jc-complaints">{complaints.map((c) => <li key={c}>{c}</li>)}</ol>
          : <p className="small muted" style={{ margin: "2px 0" }}>—</p>}

        <h3 className="jc-h"><Bi k="work" lang={L} inline /></h3>
        <table className="jc-work">
          <thead><tr>
            <th style={{ width: 28 }}><Bi k="lineNo" lang={L} /></th><th><Bi k="description" lang={L} /></th><th style={{ width: 54 }}><Bi k="type" lang={L} /></th>
            {anyPart && <th style={{ width: 80 }}><Bi k="partNo" lang={L} /></th>}<th className="num" style={{ width: 44 }}><Bi k="qty" lang={L} /></th>
            <th style={{ width: 84 }}><Bi k="technician" lang={L} /></th>
            {amounts && <><th className="num" style={{ width: 70 }}><Bi k="taxable" lang={L} /></th><th className="num" style={{ width: 56 }}><Bi k="vat" lang={L} /></th><th className="num" style={{ width: 76 }}><Bi k="total" lang={L} /></th></>}
            <th style={{ width: 36 }}><Bi k="done" lang={L} /></th>
          </tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.id}>
                <td>{i + 1}</td>
                <td><BiText en={l.description} ar={names[l.id]} lang={L} /><ItemTag t={tagOf(tags, l)} />{l.for_request && <div className="small muted"><Bi k="forRequest" lang={L} inline />: {l.for_request}</div>}
                  {l.approval_status === "pending" && <div className="small"><i>Awaiting the customer&apos;s approval</i></div>}</td>
                <td className="small"><Bi k={l.line_type === "labour" ? "labour" : "part"} lang={L} inline /></td>
                {anyPart && <td className="small mono">{l.part_no ?? ""}</td>}
                <td className="num">{D(l.qty).toString()}</td>
                <td className="small">{techs[l.id] ?? l.technician_name ?? ""}</td>
                {amounts && <><td className="num">{D(amounts[l.id]?.taxable ?? 0).toFixed(2)}</td><td className="num">{D(amounts[l.id]?.vat ?? 0).toFixed(2)}</td><td className="num">{D(amounts[l.id]?.total ?? 0).toFixed(2)}</td></>}
                <td><span className="jc-tick" /></td>
              </tr>
            ))}
            {!lines.length && <tr><td colSpan={10} className="muted">No approved work yet.</td></tr>}
          </tbody>
          {amounts && lines.length > 0 && <tfoot className="jc-totals">
            <tr><td colSpan={span}><Bi k="taxable" lang={L} inline /></td><td className="num">{sum("approved", "taxable").toFixed(2)}</td><td /></tr>
            <tr><td colSpan={span}><Bi k="vat" lang={L} inline /></td><td className="num">{sum("approved", "vat").toFixed(2)}</td><td /></tr>
            <tr><td colSpan={span}><b><Bi k="grandTotal" lang={L} inline /></b></td><td className="num"><b>{sum("approved", "total").toFixed(2)}</b></td><td /></tr>
            {pendingTotal.gt(0) && <tr><td colSpan={span} className="small"><i>Awaiting the customer&apos;s approval, not included above</i></td><td className="num small">{pendingTotal.toFixed(2)}</td><td /></tr>}
          </tfoot>}
        </table>

        <div className="jc-cond">
          <section>
            <h3 className="jc-h"><Bi k="damage" lang={L} inline /></h3>
            <DamageDiagram marks={marks} lang={L} />
          </section>
          <section>
            <h3 className="jc-h"><Bi k="valuables" lang={L} inline /></h3>
            <p style={{ margin: "2px 0 10px", minHeight: 18 }}>{j.valuables || "—"}</p>
            <h3 className="jc-h"><Bi k="remarks" lang={L} inline /></h3>
            <div className="jc-lines"><i /><i /><i /><i /><i /></div>
          </section>
        </div>

        <PrintTerms s={s} />

        <div className="jc-sign">
          <div>{/* eslint-disable-next-line @next/next/no-img-element */}
            {j.checkin_signature ? <img src={j.checkin_signature} alt="" /> : <span />}
            <div className="line"><Bi k="customerSignature" lang={L} inline />{j.checkin_signed_name ? <div className="small muted">{j.checkin_signed_name} · {dt(j.checkin_signed_at)}</div> : null}</div></div>
          <div><span /><div className="line"><Bi k="serviceAdvisorSign" lang={L} inline />{j.advisor_name ? <div className="small muted">{j.advisor_name}</div> : null}</div></div>
          <div><span /><div className="line"><Bi k="qcBy" lang={L} inline /></div></div>
          <div><span /><div className="line"><Bi k="deliveredOk" lang={L} inline /></div></div>
        </div>
      </PrintPage>
    </>
  );
}
