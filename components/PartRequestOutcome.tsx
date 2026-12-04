import { partRequestDecideAction } from "@/app/actions-ops";

/**
 * Outcome buttons for a part request that will not be handed out now (UAT, 3 Dec, third report).
 * Undecided: Not required this visit, or Follow up separately. Kept for a follow-up: Follow-up done.
 */
export function PartRequestOutcome({ id, status, back }: { id: string; status: string; back: string }) {
  const follow = status === "follow_up";
  return (
    <form action={partRequestDecideAction} className="row pr-outcome">
      <input type="hidden" name="id" value={id} /><input type="hidden" name="$back" value={back} />
      <input name="note" placeholder={follow ? "What was done (optional)" : "Note (optional)"} aria-label="Note" style={{ flex: "1 1 160px", minWidth: 120 }} />
      {follow ? <button name="outcome" value="follow_up_done" className="btn ghost sm shrink">Follow-up done</button> : <>
        <button name="outcome" value="not_needed" className="btn ghost sm shrink">Not required this visit</button>
        <button name="outcome" value="follow_up" className="btn ghost sm shrink">Follow up separately</button></>}
    </form>
  );
}
