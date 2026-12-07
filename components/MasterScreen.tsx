import type { Ctx } from "@/lib/access";
import { getMaster, masterModule, groupNatures } from "@/lib/services/master-forms";
import { AccountGroupAutofill } from "@/components/AccountGroupAutofill";
import { ShowForFields } from "@/components/ShowForFields";
import { MasterTabs, masterTabs } from "@/components/MasterTabs";
import { Popup } from "@/components/Popup";
import { can } from "@/lib/access";
import { saveMasterAction, masterActiveAction } from "@/app/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Flash, Link, PageHead } from "@/components/ui";

/* eslint-disable @typescript-eslint/no-explicit-any */
const show = (v: any) => (v === null || v === undefined ? "" : Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));

/**
 * One master list with its add, edit and deactivate forms (Settings, Masters). The Chart of accounts shows the same
 * screen under Accounting too (client, 4 Dec): `back` is the screen's own address and `title` its heading there.
 */
export async function MasterScreen({ ctx, mkey, sp, back, title, sub, tabs = true }: { ctx: Ctx; mkey: string; sp: Record<string, string>; back: string; title?: string; sub?: string; tabs?: boolean }) {
  const { def, rows, options } = await getMaster(ctx, mkey);
  const natures = mkey === "accounts" ? await groupNatures(ctx) : null;
  const keyOf = (r: any) => JSON.stringify(def.pk.map((k) => r[k]));
  const editing = sp.edit ? rows.find((r) => keyOf(r) === sp.edit) : null;
  const mod = masterModule(def) as Parameters<typeof can>[1];
  const canEdit = can(ctx, mod, "edit");
  const canCreate = can(ctx, mod, "create") && !def.noCreate;
  const label = (f: (typeof def.fields)[number], v: any) => (options[f.name]?.find(([o]) => o === String(v))?.[1] ?? show(v));
  const form = (r: any | null) => <MasterForm def={def} options={options} mkey={mkey} back={back} r={r} />;
  return (
    <>
      <PageHead title={title ?? "Masters"} sub={sub ?? `${def.title}: ${def.note}`}>
        {!editing && canCreate && <Popup id="add-master" wide title={`Add to ${def.title}`} label="+ Add new" className="btn sm">{form(null)}</Popup>}
      </PageHead>
      {natures && <AccountGroupAutofill natures={natures} />}
      {tabs && <MasterTabs list={masterTabs(ctx)} at={mkey} />}
      <Flash sp={sp} />
      {editing && canEdit && <div className="card"><h2>Edit</h2>{form(editing)}</div>}
      <div className="card">
        <table>
          <thead><tr>{def.fields.map((f) => <th key={f.name}>{f.label}</th>)}{def.hasActive && <th>Active</th>}<th><span className="vh">Actions</span></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={keyOf(r)} style={def.hasActive && !r.active ? { opacity: 0.55 } : {}}>
              {def.fields.map((f) => <td key={f.name} className={f.type === "textarea" ? "small" : ""}>{label(f, r[f.name])}</td>)}
              {def.hasActive && <td>{r.active ? "Yes" : "No"}</td>}
              <td style={{ whiteSpace: "nowrap" }}>{canEdit && <>
                <Link className="btn ghost sm" href={`${back}?edit=${encodeURIComponent(keyOf(r))}`}>Edit</Link>{" "}
                {/* Client, 7 Dec: the vendor profile (finance, transactions, items purchased). */}
                {mkey === "suppliers" && <><Link className="btn ghost sm" href={`/purchasing/suppliers/${r.id}`}>Profile</Link>{" "}</>}
                {def.hasActive && <form action={masterActiveAction} className="inline"><input type="hidden" name="$master" value={mkey} /><input type="hidden" name="$key" value={keyOf(r)} /><input type="hidden" name="$back" value={back} />
                  <input type="hidden" name="active" value={r.active ? "false" : "true"} /><ConfirmButton className="btn ghost sm" message={r.active ? "Deactivate this record? It stops being offered on new documents; existing documents keep it." : "Activate this record again?"}>{r.active ? "Deactivate" : "Activate"}</ConfirmButton></form>}
              </>}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </>
  );
}

/**
 * The add or edit form of one master record. Client, 7 Dec: the item profile opens the same edit form in a popup,
 * and `back` brings the user back to the profile after saving.
 */
export function MasterForm({ def, options, mkey, back, r }: { def: Awaited<ReturnType<typeof getMaster>>["def"]; options: Record<string, [string, string][]>; mkey: string; back: string; r: any | null }) {
  const label = (f: (typeof def.fields)[number], v: any) => (options[f.name]?.find(([o]) => o === String(v))?.[1] ?? show(v));
  const keyOf = (r: any) => JSON.stringify(def.pk.map((k) => r[k]));
  // A name kept on an older record that is not in the list (client, 4 Dec: brands) stays selected.
  const optsFor = (f: (typeof def.fields)[number], v: any) => {
    const o = options[f.name] ?? [];
    return f.addList && v && !o.some(([x]) => x === String(v)) ? [[String(v), String(v)] as [string, string], ...o] : o;
  };
  return (
    <form action={saveMasterAction}>
      <input type="hidden" name="$master" value={mkey} /><input type="hidden" name="$back" value={back} />
      {r && <input type="hidden" name="$key" value={keyOf(r)} />}
      <div className="row">
        {/* Client, 7 Dec: fields that depend on another (the item's Inventory / Non-inventory) change as it changes. */}
        {def.fields.some((f) => f.showFor) && <ShowForFields kindSwitch={mkey === "items"} />}
        {def.fields.map((f) => {
          const locked = !!r && def.pk.includes(f.name);
          const v = r ? r[f.name] : undefined;
          return (
            <div className="field" key={f.name} style={f.type === "textarea" ? { flexBasis: "100%" } : {}} {...(f.showFor ? { "data-show-field": f.showFor.field, "data-show-values": f.showFor.values.join(",") } : {})}>
              <label>{f.label}{f.required ? "" : " (optional)"}</label>
              {locked ? <input value={label(f, v)} disabled />
                : f.type === "bool" ? <input type="checkbox" name={f.name} defaultChecked={!!v} style={{ width: "auto", minHeight: 0 }} />
                : f.type === "textarea" ? <textarea name={f.name} defaultValue={show(v)} required={f.required} />
                : f.type === "select" ? <select name={f.name} data-add={f.lookup ? `list:${f.lookup}` : f.addList ? `list:${f.addList}` : undefined} defaultValue={v ?? ""} required={f.required} title={f.hint}><option value="">—</option>{optsFor(f, v).map(([o, l]) => <option key={o} value={o}>{l}</option>)}</select>
                : f.type === "date" || f.type === "time" ? <input type={f.type} name={f.name} defaultValue={f.type === "time" ? show(v).slice(0, 5) : show(v)} required={f.required} />
                : <input name={f.name} defaultValue={show(v)} required={f.required} inputMode={f.type === "number" ? "decimal" : undefined} title={f.hint} placeholder={!f.required && f.hint?.startsWith("3 to 8 digits") ? "Next free number" : undefined} data-rule={f.rule} />}
            </div>
          );
        })}
      </div>
      <button className="btn">{r ? "Save changes" : "Add"}</button>{r && <> <Link className="btn ghost" href={back}>Cancel</Link></>}
    </form>
  );
}
