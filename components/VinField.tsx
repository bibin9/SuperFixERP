"use client";
import { useEffect, useRef, useState } from "react";
import { CameraScan } from "./ScanBox";
import { VIN_LENGTH, cleanVin, vinFromScan } from "@/lib/id-rules";

/**
 * The VIN box on the car forms. Typing stops at 17 characters (letters and digits, no I, O or Q).
 * "Scan" reads the VIN barcode (a USB or Bluetooth scanner types it and presses Enter, or the phone camera
 * reads it). A scanned VIN is locked so nobody types over it; "Retype" clears it to enter it by hand.
 */
export function VinField({ name = "vin", defaultValue = "", id, label = "VIN (17 characters)" }: { name?: string; defaultValue?: string; id?: string; label?: string }) {
  const [vin, setVin] = useState(cleanVin(defaultValue ?? ""));
  const [scanned, setScanned] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [camera, setCamera] = useState(false);
  const [canCamera, setCanCamera] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const fid = id ?? `vin-${name}`;
  useEffect(() => { setCanCamera("BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia); }, []);
  useEffect(() => { if (scanning) scanRef.current?.focus(); }, [scanning]);

  const take = (raw: string) => {
    const v = vinFromScan(raw);
    if (!v) { setMsg("No 17-character VIN in that code. Scan again or type it."); return; }
    setVin(v); setScanned(true); setScanning(false); setCamera(false); setMsg(null);
  };

  return (
    <div className="field vinfield">
      <label htmlFor={fid}>{label}{scanned && <span className="pill green" style={{ marginLeft: 6 }}>scanned</span>}</label>
      <div className="picker">
        <input id={fid} name={name} value={vin} readOnly={scanned} maxLength={VIN_LENGTH} minLength={VIN_LENGTH} autoComplete="off" spellCheck={false}
          pattern="[A-HJ-NPR-Za-hj-npr-z0-9]{17}" title="17 letters and digits, without I, O or Q" style={{ textTransform: "uppercase" }}
          onChange={(e) => { if (!scanned) setVin(cleanVin(e.target.value)); }} aria-describedby={`${fid}-n`} />
        {scanned
          ? <button type="button" className="btn ghost sm" onClick={() => { setScanned(false); setVin(""); }}>Retype</button>
          : <button type="button" className="btn ghost sm" onClick={() => { setScanning((s) => !s); setMsg(null); }} aria-expanded={scanning}>Scan</button>}
      </div>
      {scanned && <input type="hidden" name={`${name}_scanned`} value="1" />}
      <div id={`${fid}-n`} className="small muted">{scanned ? "Read from the scan, so it cannot be changed." : `${vin.length} of ${VIN_LENGTH}`}</div>
      {scanning && !scanned && (
        <div className="scanbox" style={{ marginTop: 6 }}>
          <div className="picker">
            <input ref={scanRef} type="search" enterKeyHint="go" autoComplete="off" aria-label="Scan the VIN barcode" placeholder="Scan the VIN barcode now" data-scan
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); take(e.currentTarget.value); e.currentTarget.value = ""; } }} />
            {canCamera && <button type="button" className="btn ghost sm" onClick={() => setCamera(true)}>Camera</button>}
          </div>
          {msg && <div className="small red-text" role="status">{msg}</div>}
          {camera && <CameraScan onClose={() => setCamera(false)} onCode={(c) => take(c)} />}
        </div>
      )}
    </div>
  );
}
