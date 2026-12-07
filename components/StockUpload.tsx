import { Popup } from "@/components/Popup";
import { ConfirmButton } from "@/components/ConfirmButton";
import { checkStockUploadAction, postStockUploadAction, discardStockUploadAction } from "@/app/actions-stock-upload";
import { UPLOAD_COLUMNS, type UploadLine } from "@/lib/services/stock-upload";
import type { getStockUpload, recentStockUploads } from "@/lib/services/stock-upload";

type Upload = NonNullable<Awaited<ReturnType<typeof getStockUpload>>>;
type Recent = Awaited<ReturnType<typeof recentStockUploads>>;

const WHAT: Record<UploadLine["action"], [string, string]> = {
  create: ["New part", "violet"], receive: ["Load stock", "green"], create_receive: ["New part + stock", "green"], skip: ["Skipped", "grey"], error: ["Problem", "red"],
};
const KIND = { opening: "Opening stock", receipt: "Receipt without a purchase order" };
const when = (d: Date | null) => d ? new Date(d).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

/**
 * Bulk stock upload (client, 7 Dec) on the Stock by branch screen: the "Bulk upload" popup takes the filled
 * template; after the check, a second popup lists every line with what will happen, and Post (shown only
 * while the checked file is waiting) loads it once.
 */
export function StockUploadButton({ branches, current, recent }: { branches: { id: string; code: string; name_en: string }[]; current: string | null; recent: Recent }) {
  return (
    <Popup id="bulk-upload" wide title="Bulk stock upload" label="Bulk upload" className="btn sm">
      <ol className="small" style={{ margin: "0 0 10px", paddingLeft: 18 }}>
        <li>Download the template: <a href="/api/stock/upload-template?format=xlsx" download>Excel</a> · <a href="/api/stock/upload-template?format=csv" download>CSV</a> · or <a href="/api/stock/upload-template?format=xlsx&parts=1" download>with all my parts listed</a> (fill in only Quantity and Unit cost).</li>
        <li>Fill one line per part and branch. Lines marked EXAMPLE are skipped; delete them or leave them.</li>
        <li>Choose the file and press Check file. You see what each line will do; nothing is loaded until you press Post.</li>
      </ol>
      <form action={checkStockUploadAction} encType="multipart/form-data">
        <div className="row">
          <div className="field"><label>Branch</label><select name="branch_id" defaultValue={current ?? undefined} required>{branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name_en}</option>)}</select></div>
          <div className="field"><label>What you are loading</label><select name="kind" required><option value="opening">Opening stock</option><option value="receipt">Receipt without a purchase order</option></select></div>
          <div className="field"><label>Reference (optional)</label><input name="ref" placeholder="e.g. Stock take 1 Jan, delivery note no." maxLength={120} /></div>
        </div>
        <div className="row">
          <div className="field"><label>Filled template (Excel .xlsx or CSV, up to 5 MB)</label><input type="file" name="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" /></div>
        </div>
        <details><summary className="small">Or paste the lines (with the header row)</summary>
          <div className="field"><label>Lines</label><textarea name="file_text" rows={4} aria-label="Stock upload lines" placeholder={`${UPLOAD_COLUMNS.map((c) => c.label).join(",")}\nYAS,FLT-AIR-1780,,,,,,,,,,24,28.50`} /></div>
        </details>
        <div className="row" style={{ marginTop: 8 }}><div className="shrink"><button className="btn">Check file</button></div></div>
      </form>
      <details style={{ marginTop: 10 }}><summary className="small"><b>What each column means</b></summary>
        <table className="small"><tbody>{UPLOAD_COLUMNS.map((c) => <tr key={c.key}><td><b>{c.label}</b></td><td>{c.note}</td></tr>)}</tbody></table>
        <p className="small muted">Opening stock loads once per part and branch; a part already loaded is skipped (use a receipt, or a stock adjustment to correct a count). The stock is valued at the unit cost given, the average cost is updated and the journal is posted, as with the single receipt form. Parts waiting on job cards are served first.</p>
      </details>
      {recent.length > 0 && <details style={{ marginTop: 6 }}><summary className="small"><b>Recent uploads</b></summary>
        <table className="small"><thead><tr><th>When</th><th>Branch</th><th>Type</th><th>File</th><th>Lines</th><th>Status</th></tr></thead>
          <tbody>{recent.map((r) => <tr key={r.id}><td>{when(r.created_at)}</td><td>{r.branch_code}</td><td>{KIND[r.kind as "opening"]}</td>
            <td><a href={`/stock?upload=${r.id}#stock-upload-${r.status === "posted" ? "posted" : "checked"}`}>{r.file_name || "Pasted lines"}</a></td><td>{r.n}</td>
            <td><span className={`pill ${r.status === "posted" ? "green" : r.status === "checked" ? "amber" : "grey"}`}>{r.status === "checked" ? "Waiting to post" : r.status === "posted" ? "Posted" : "Discarded"}</span></td></tr>)}</tbody></table>
      </details>}
    </Popup>
  );
}

export function StockUploadReview({ u, mayPost }: { u: Upload; mayPost: boolean }) {
  const posted = u.status === "posted";
  const id = posted ? "stock-upload-posted" : "stock-upload-checked";
  const res = new Map((u.result ?? []).map((r) => [r.line, r]));
  const s = u.summary;
  return (
    <Popup key={`${u.id}-${u.status}`} id={id} wide title={posted ? "Bulk upload posted" : u.status === "discarded" ? "Bulk upload discarded" : "Check the upload, then post"}
      label={posted ? "Last upload" : "Review upload"} className="btn ghost sm">
      <p className="small">
        <b>{u.file_name || "Pasted lines"}</b> · {KIND[u.kind]} · {u.branch_code}{u.ref ? ` · ${u.ref}` : ""} · checked by {u.created_name} {when(u.created_at)}
        {posted && <> · posted by {u.posted_name} {when(u.posted_at)}</>}
      </p>
      <p>
        <span className="pill green">{s.ready} ready</span>{" "}
        {s.newParts > 0 && <><span className="pill violet">{s.newParts} new part(s)</span>{" "}</>}
        {s.skipped > 0 && <><span className="pill grey">{s.skipped} skipped</span>{" "}</>}
        {s.errors > 0 && <span className="pill red">{s.errors} with a problem</span>}
      </p>
      {u.status === "checked" && s.ready === 0 && <div className="flash err" role="alert">Nothing in this file can be loaded{s.errors ? `: ${s.errors} line(s) with a problem` : ""}{s.skipped ? `, ${s.skipped} skipped` : ""}. See each line below, correct the file and check it again.</div>}
      {u.status === "checked" && s.ready > 0 && s.errors > 0 && <p className="small muted">Lines with a problem are not loaded. Correct them in the file and check it again, or post the ready lines now and upload the corrected lines later.</p>}
      {u.status === "discarded" && <div className="flash err">This upload was discarded. Nothing was loaded.</div>}
      <div style={{ maxHeight: "50vh", overflow: "auto" }}>
        <table className="small">
          <thead><tr><th>Line</th><th>Branch</th><th>Part</th><th>What happens</th><th className="num">Quantity</th><th className="num">Unit cost</th><th>{posted ? "Result" : "Note"}</th></tr></thead>
          <tbody>{u.lines.map((l) => {
            const r = res.get(l.line);
            return (
              <tr key={l.line}><td>{l.line}</td><td>{l.branch_code}</td><td>{l.part_no}<div className="muted">{l.description}</div></td>
                <td><span className={`pill ${WHAT[l.action][1]}`}>{WHAT[l.action][0]}</span></td>
                <td className="num">{l.qty ?? ""}</td><td className="num">{l.unit_cost ?? ""}</td>
                <td>{posted && r ? <span style={{ color: r.ok ? "var(--green)" : "var(--late)" }}>{r.ok ? "✓ " : "✗ "}{r.message}</span> : l.message}</td></tr>
            );
          })}</tbody>
        </table>
      </div>
      {u.status === "checked" && mayPost && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 10 }}>
          {s.ready > 0 && <form action={postStockUploadAction} style={{ margin: 0 }}><input type="hidden" name="id" value={u.id} />
            <ConfirmButton className="btn" message={`Load ${s.ready} line(s) at ${u.branch_code}? This posts stock and the journal and cannot be undone here.`}>Post {s.ready} line(s)</ConfirmButton></form>}
          <form action={discardStockUploadAction} style={{ margin: 0 }}><input type="hidden" name="id" value={u.id} /><button className="btn ghost">Discard</button></form>
          <a className="btn ghost" href="/stock#bulk-upload">Check another file</a>
        </div>
      )}
      {u.status !== "checked" && <div style={{ display: "flex", gap: 8, marginTop: 10 }}><a className="btn ghost" href="/stock#bulk-upload">Upload another file</a></div>}
    </Popup>
  );
}
