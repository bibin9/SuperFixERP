"use client";
import { useState } from "react";
import { quickAddAction } from "@/app/actions-quick";

type C = { group_name: string; name_en: string };

/**
 * Complaints picked from the master list (as chips) plus the customer's own words; saved as one text.
 * A complaint that is not in the list is added from here (UAT, 2 Dec): it is saved to the complaints master when
 * the user may add to it, and picked straight away.
 */
export function ComplaintPicker({ list: initial, name = "complaints", defaultValue = "", required = false, canAdd = false }:
  { list: C[]; name?: string; defaultValue?: string; required?: boolean; canAdd?: boolean }) {
  const [list, setList] = useState<C[]>(initial);
  const known = new Set(list.map((c) => c.name_en));
  const parts = defaultValue.split(/\.\s+|\n/).map((s) => s.trim().replace(/\.$/, "")).filter(Boolean);
  const [chips, setChips] = useState<string[]>(parts.filter((p) => known.has(p)));
  const [notes, setNotes] = useState(parts.filter((p) => !known.has(p)).join(". "));
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newGroup, setNewGroup] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const groups = [...new Set(list.map((c) => c.group_name))];
  const value = [...chips, notes.trim()].filter(Boolean).join(". ");

  const add = async () => {
    const n = newName.trim().replace(/\.$/, "");
    if (!n) { setErr("Type the complaint."); return; }
    setErr(null);
    const existing = list.find((c) => c.name_en.toLowerCase() === n.toLowerCase());
    if (existing) { if (!chips.includes(existing.name_en)) setChips([...chips, existing.name_en]); setNewName(""); setAdding(false); return; }
    if (canAdd) {
      setBusy(true);
      const r = await quickAddAction("complaints", { group_name: newGroup.trim() || "Other", name_en: n });
      setBusy(false);
      if (!r.ok) { setErr(r.err); return; }
      setList([...list, { group_name: newGroup.trim() || "Other", name_en: n }]);
    }
    setChips([...chips, n]);
    setNewName(""); setAdding(false);
  };

  return (
    <div className="cpick">
      <input type="hidden" name={name} value={value} />
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <select value="" onChange={(e) => { const v = e.target.value; if (v && !chips.includes(v)) setChips([...chips, v]); }} aria-label="Choose a complaint"
          required={required && !value} data-add="off" style={{ flex: 1 }}>
          <option value="">+ Choose a complaint…</option>
          {groups.map((g) => <optgroup key={g} label={g}>{list.filter((c) => c.group_name === g).map((c) => <option key={c.name_en} value={c.name_en} disabled={chips.includes(c.name_en)}>{c.name_en}</option>)}</optgroup>)}
        </select>
        {!adding && <button type="button" className="btn ghost sm shrink" onClick={() => setAdding(true)}>+ Not in the list</button>}
      </div>
      {adding && (
        <div className="row" style={{ gap: 8, alignItems: "flex-end", marginTop: 6 }}>
          <div className="field"><label>New complaint</label><input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus maxLength={200}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } }} placeholder="e.g. Steering wheel vibrates" /></div>
          {canAdd && <div className="field" style={{ maxWidth: 200 }}><label>Group</label><input value={newGroup} onChange={(e) => setNewGroup(e.target.value)} list="complaint-groups" placeholder="Other" />
            <datalist id="complaint-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist></div>}
          <button type="button" className="btn sm shrink" disabled={busy} onClick={() => void add()}>{busy ? "Adding…" : canAdd ? "Add to the list" : "Add"}</button>
          <button type="button" className="btn ghost sm shrink" onClick={() => { setAdding(false); setErr(null); }}>Cancel</button>
        </div>
      )}
      {err && <div className="small red-text" role="alert">{err}</div>}
      {chips.length > 0 && <div className="cchips">{chips.map((c) => <span key={c} className="cchip">{c}<button type="button" onClick={() => setChips(chips.filter((x) => x !== c))} aria-label={`Remove ${c}`}>×</button></span>)}</div>}
      <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Extra notes in the customer's words (optional)" rows={2} aria-label="Extra notes in the customer's words" />
    </div>
  );
}
