import { Popup } from "@/components/Popup";
import { ConfirmButton } from "@/components/ConfirmButton";

/**
 * Cancel, withdraw or discard a document (UAT, 2 Dec): a small button at the top of the page that opens a popup
 * asking why, from the lost/cancel reason pick list. The record is kept, marked cancelled, never deleted.
 */
export function CancelDoc({ id, label, title, action, fields, reasons, note, confirm, button, blocked }: {
  id: string; label: string; title: string; action: (fd: FormData) => Promise<void>;
  fields: Record<string, string>; reasons: { code: string; name_en: string }[]; note: React.ReactNode; confirm: string; button: string;
  /** Why it cannot be cancelled now: shown instead of the form. */
  blocked?: string | null;
}) {
  return (
    <Popup id={id} title={title} label={label} className="btn ghost sm red-text">
      {blocked ? <p className="small">{blocked}</p> : (
        <form action={action}>
          {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <p className="small muted">{note}</p>
          <div className="field"><label>Reason</label><select name="reason" data-add="list:lost_reason" required defaultValue="">
            <option value="" disabled>Choose a reason</option>{reasons.map((r) => <option key={r.code} value={r.name_en}>{r.name_en}</option>)}</select></div>
          <div className="field"><label>Note (optional)</label><input name="note" /></div>
          <ConfirmButton className="btn red" message={confirm}>{button}</ConfirmButton>
        </form>
      )}
    </Popup>
  );
}
