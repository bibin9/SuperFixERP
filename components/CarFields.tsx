"use client";
import { useState } from "react";

/**
 * Make and model of a car from the master lists (UAT, 2 Dec): picking a make shows only its models. Both are
 * searchable and have "+ Add new". The car keeps the names picked, so a value not in the list (an old car) is kept.
 */
export function MakeModel({ makes, make, model }: { makes: { name: string; models: string[] }[]; make?: string; model?: string }) {
  const [mk, setMk] = useState(make ?? "");
  const known = makes.some((m) => m.name === mk);
  const models = makes.find((m) => m.name === mk)?.models ?? [];
  const withOld = model && !models.includes(model) ? [model, ...models] : models;
  return (
    <>
      <div className="field"><label>Make</label>
        <select name="make" required value={mk} onChange={(e) => setMk(e.target.value)} data-add="vehicle-makes" data-search="on">
          <option value="">Choose the make</option>
          {!known && mk && <option value={mk}>{mk}</option>}
          {makes.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
        </select></div>
      <div className="field"><label>Model</label>
        <select key={mk} name="model" required defaultValue={mk === make ? model ?? "" : ""} data-add="vehicle-models" data-search="on" disabled={!mk}>
          <option value="">{mk ? "Choose the model" : "Choose the make first"}</option>
          {withOld.map((m) => <option key={m} value={m}>{m}</option>)}
        </select></div>
    </>
  );
}

/** A dropdown of names from a master list, keeping a value that is no longer in it. */
export function NameSelect({ name, values, value, add, label, required }: { name: string; values: string[]; value?: string | null; add: string; label: string; required?: boolean }) {
  const all = value && !values.includes(value) ? [value, ...values] : values;
  return (
    <div className="field"><label>{label}</label>
      <select name={name} defaultValue={value ?? ""} data-add={add} data-search="on" required={required}>
        <option value="">{required ? "Choose" : "—"}</option>
        {all.map((v) => <option key={v} value={v}>{v}</option>)}
      </select></div>
  );
}
