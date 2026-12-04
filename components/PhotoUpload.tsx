"use client";
import { useState } from "react";

type Up = { key: string; name: string; label: string; url: string; pct: number; err?: string; id?: string };

/**
 * Check-in photos upload in the background as soon as they are chosen (UAT, 2 Dec): no page reload, so what was
 * typed in the check-in above stays. Each photo shows a thumbnail with its progress, or the reason it failed.
 */
export function PhotoUpload({ jobId, labels }: { jobId: string; labels: string[] }) {
  const [label, setLabel] = useState(labels[0] ?? "Other");
  const [ups, setUps] = useState<Up[]>([]);
  const set = (key: string, p: Partial<Up>) => setUps((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));

  function send(file: File) {
    const key = crypto.randomUUID();
    setUps((xs) => [...xs, { key, name: file.name, label, url: URL.createObjectURL(file), pct: 0 }]);
    const fd = new FormData(); fd.append("photo", file); fd.append("label", label);
    const x = new XMLHttpRequest();
    x.open("POST", `/api/jobs/${jobId}/photos`);
    x.upload.onprogress = (e) => { if (e.lengthComputable) set(key, { pct: Math.round((e.loaded / e.total) * 100) }); };
    x.onload = () => {
      let body: { id?: string; error?: string } = {};
      try { body = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300 && body.id) set(key, { pct: 100, id: body.id });
      else set(key, { err: body.error ?? "Could not upload. Try again." });
    };
    x.onerror = () => set(key, { err: "No connection. Try again." });
    x.send(fd);
  }

  return (
    <div className="photoup">
      <div className="row" style={{ marginTop: 10, alignItems: "flex-end" }}>
        <div className="field"><label htmlFor="pu-label">What it shows</label><select id="pu-label" value={label} onChange={(e) => setLabel(e.target.value)}>{labels.map((l) => <option key={l}>{l}</option>)}</select></div>
        <div className="field"><label htmlFor="pu-file">Add photos (they upload when chosen)</label>
          <input id="pu-file" type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic"
            onChange={(e) => { const fs = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; fs.forEach(send); }} /></div>
      </div>
      {ups.length > 0 && <div className="photos" aria-live="polite">
        {ups.map((u) => (
          <a key={u.key} href={u.id ? `/api/attachments/${u.id}` : undefined} target="_blank" rel="noreferrer" className="photo">
            {/* eslint-disable-next-line @next/next/no-img-element */}<img src={u.url} alt={u.name} />
            <span className="plabel">{u.err ? <b className="neg">{u.err}</b> : u.id ? `${u.label} ✓` : `${u.label} · ${u.pct}%`}</span>
          </a>))}
      </div>}
    </div>
  );
}
