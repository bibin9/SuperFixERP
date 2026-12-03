import { minutesText } from "@/lib/services/workshop";
import { STATUS_LABEL } from "@/lib/services/jobs";
import { Plate } from "@/components/ui";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const COLS = ["approved", "awaiting_parts", "in_progress", "quality_check", "ready"];

/** Who has to act next on a car, in plain words, from the clock events (not only the job status). */
const nextOwner = (j: Row) => {
  const w = j.work as { working: string[]; paused: string[]; waiting: string[]; done: string[]; allDone: boolean } | undefined;
  if (j.status === "invoiced") return "front desk, hand over (paid or invoiced)";
  if (j.status === "ready") return "front desk, invoice and hand over";
  if (j.status === "quality_check") return "branch user, quality check";
  if (j.waiting_parts || j.status === "awaiting_parts") return "store, parts";
  if (!w || (!w.working.length && !w.paused.length && !w.waiting.length && !w.done.length)) return "foreman, assign a technician";
  if (w.allDone) return "work finished: branch user sends it to quality check";
  if (w.working.length) return `${w.working.join(", ")}, working`;
  if (w.paused.length) return `${w.paused.join(", ")}, paused`;
  return `${w.waiting.join(", ")}, start work`;
};

/** Board tiles grouped by status; the colour shows time to the promised time (green, amber, red). */
export function BoardTiles({ jobs, link, columns }: { jobs: Row[]; link?: boolean; columns?: boolean }) {
  if (!jobs.length) return <p className="muted">No cars in the workshop.</p>;
  return (
    <div className={columns ? "wallcols" : ""}>{COLS.map((s) => {
      // An invoiced car still at the branch waits for collection with the ready ones (UAT, 3 Dec: same count as Today's work).
      const list = jobs.filter((j) => j.status === s || (s === "ready" && j.status === "invoiced"));
      if (!list.length && !columns) return null;
      return <section key={s} style={{ marginBottom: 16 }}><h2 style={{ fontSize: 15 }}>{STATUS_LABEL[s]} ({list.length})</h2>
        <div className={columns ? "colstack" : "board"}>{list.map((j) => {
          const body = <>
            <Plate v={j} /> <span className="small">{j.doc_no}</span>
            <div className="small">{j.make} {j.model}{j.bay_code ? ` · bay ${j.bay_code}` : ""}</div>
            <div className="small">{j.technicians ?? "Not assigned"}</div>
            {/* UAT, 3 Dec: a finished car waiting for the customer is not "late in the workshop". */}
            <div className="small">{["ready", "invoiced"].includes(j.status) ? `Waiting for collection${j.waitingMin != null ? ` for ${minutesText(j.waitingMin)}` : ""}`
              : j.minutesLeft === null ? "No promised time" : j.minutesLeft >= 0 ? `Due in ${minutesText(j.minutesLeft)}` : `Late in the workshop by ${minutesText(-j.minutesLeft)}`}</div>
            <div className="small"><b>Next: {nextOwner(j)}</b></div>
          </>;
          return link ? <a key={j.id} href={`/jobs/${j.id}`} className={`tile ${j.colour}`} style={{ textDecoration: "none", color: "inherit" }}>{body}</a> : <div key={j.id} className={`tile ${j.colour}`}>{body}</div>;
        })}</div></section>;
    })}</div>
  );
}
