import { extraWorkAction } from "@/app/actions-ops";
import { Popup } from "./Popup";

/**
 * "Found extra work" for the technician: a short report that alerts the advisor. It adds nothing to the job
 * and changes no status; the advisor quotes the work and the customer approves it as before.
 */
export function ExtraWorkButton({ jobId, back, lineId, lines, id, className }: {
  jobId: string; back: string; lineId?: string; lines?: { id: string; description: string }[]; id: string; className?: string;
}) {
  return (
    <Popup id={id} title="Found extra work" label="Found extra work" className={className ?? "btn ghost sm"}>
      <form action={extraWorkAction}>
        <input type="hidden" name="job_id" value={jobId} /><input type="hidden" name="$back" value={back} />
        {lineId && <input type="hidden" name="line_id" value={lineId} />}
        <p className="small muted">Tell the advisor what else the car needs. Do not start it yet: the advisor quotes it and the customer approves it first. Carry on with the approved work.</p>
        {!lineId && lines && lines.length > 0 && (
          <div className="field"><label>Found while doing (optional)</label><select name="line_id" defaultValue=""><option value="">—</option>{lines.map((l) => <option key={l.id} value={l.id}>{l.description}</option>)}</select></div>
        )}
        <div className="field"><label>What did you find?</label><input name="description" required maxLength={500} placeholder="For example: front brake discs worn, need replacing" /></div>
        <div className="field"><label>Note for the advisor (optional)</label><textarea name="note" /></div>
        <button className="btn green">Send to the advisor</button>
      </form>
    </Popup>
  );
}
