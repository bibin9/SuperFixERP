import fs from "node:fs";
import path from "node:path";
import { PDFDocument, PDFFont, PDFImage, PDFPage, rgb, degrees, type RGB } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import QRCode from "qrcode";
import type { PrintLang } from "../print-text";

/**
 * PDF export (client, 5 Dec: "proper PDF generation for all the bills including PO and all the main vouchers; export
 * to PDF is mandatory"). One A4 layout for every document: the letterhead, the title in English and Arabic as the
 * print language says, the parties, the lines (wrapped, carried over to the next page with the column heads), the
 * totals, the amount in words, notes, terms, signature lines and a footer with the page number and who printed it.
 * The file is built on the server, so it is the same on every computer and phone.
 */
export type Bi = readonly [string, string];
export type PdfColumn = { label: Bi; w: number; align?: "left" | "right" | "center" };
export type PdfSpec = {
  lang: PrintLang;
  company: { name_en: string; name_ar: string | null; trn: string | null };
  branch: { name_en: string; name_ar: string | null; address: string | null; emirate: string | null; phone: string | null };
  title: Bi;
  docNo: string;
  /** Short facts beside the title: date, due date, status. */
  meta: { label: Bi; value: string }[];
  /** A word stamped across the page when the document is not final (Draft, Cancelled, Waiting for approval). */
  stamp?: string | null;
  /** Blocks under the letterhead: supplier, customer, branch, vehicle. */
  parties: { label: Bi; lines: string[] }[];
  columns: PdfColumn[];
  rows: string[][];
  /** Rows shown in bold under the lines (column totals of a journal). */
  footRows?: string[][];
  totals: { label: Bi; value: string; strong?: boolean }[];
  words?: string | null;
  notes: { label: Bi; text: string }[];
  terms?: { en: string; ar: string };
  qr?: string | null;
  sign: Bi[];
  printedBy: string;
  printedAt: string;
};

const A4: [number, number] = [595.28, 841.89];
const M = 36;
const INK = rgb(0.06, 0.09, 0.16), INK2 = rgb(0.2, 0.25, 0.33), MUTED = rgb(0.36, 0.4, 0.47), LINE = rgb(0.84, 0.87, 0.91);
const BAND = rgb(0.95, 0.96, 0.97), RED = rgb(0.83, 0.16, 0.22);
const ARABIC = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;

type Fonts = { en: PDFFont; enB: PDFFont; ar: PDFFont; arB: PDFFont };
let fontBytes: Record<string, Buffer> | null = null;
function loadFontBytes() {
  if (fontBytes) return fontBytes;
  const dir = path.join(process.cwd(), "lib", "pdf", "fonts");
  fontBytes = Object.fromEntries(["Poppins-400.woff", "Poppins-600.woff", "DejaVuSans.ttf", "DejaVuSans-Bold.ttf"].map((f) => [f, fs.readFileSync(path.join(dir, f))]));
  return fontBytes;
}

/** Labels in the print language: English, Arabic, or both. */
export function biText(b: Bi, lang: PrintLang, sep = " / ") {
  if (lang === "en" || !b[1]) return b[0];
  if (lang === "ar") return b[1];
  return `${b[0]}${sep}${b[1]}`;
}

class Writer {
  doc: PDFDocument; f: Fonts; page!: PDFPage; y = 0; logo: PDFImage | null; spec: PdfSpec;
  enSet: Set<number>;
  constructor(doc: PDFDocument, f: Fonts, logo: PDFImage | null, spec: PdfSpec) {
    this.doc = doc; this.f = f; this.logo = logo; this.spec = spec;
    this.enSet = new Set(f.en.getCharacterSet());
  }
  /** Poppins for Latin text; DejaVu for Arabic and for any character Poppins does not have. */
  font(t: string, bold = false) {
    if (ARABIC.test(t) || [...t].some((ch) => !this.enSet.has(ch.codePointAt(0)!))) return bold ? this.f.arB : this.f.ar;
    return bold ? this.f.enB : this.f.en;
  }
  width(t: string, size: number, bold = false) { return visualRuns(clean(t)).reduce((w, r) => w + this.font(r, bold).widthOfTextAtSize(r, size), 0); }
  text(t: string, x: number, y: number, size: number, o: { bold?: boolean; color?: RGB; align?: "left" | "right" | "center"; w?: number } = {}) {
    const s = clean(t);
    if (!s) return;
    const runs = visualRuns(s);
    const tw = runs.reduce((w, r) => w + this.font(r, o.bold).widthOfTextAtSize(r, size), 0);
    // An Arabic-only document sets Arabic lines from the right edge of their space.
    const align = o.align ?? (this.spec.lang === "ar" && rtl(s) && o.w ? "right" : "left");
    let cx = x + (align === "right" ? (o.w ?? 0) - tw : align === "center" ? ((o.w ?? 0) - tw) / 2 : 0);
    for (const r of runs) {
      const font = this.font(r, o.bold);
      this.page.drawText(r, { x: cx, y, size, font, color: o.color ?? INK });
      cx += font.widthOfTextAtSize(r, size);
    }
  }
  /** Breaks text into lines that fit the width (long words are cut). */
  wrap(t: string, size: number, w: number, bold = false): string[] {
    const out: string[] = [];
    for (const para of clean(t, true).split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (this.width(next, size, bold) <= w) { line = next; continue; }
        if (line) out.push(line);
        let rest = word;
        while (this.width(rest, size, bold) > w && rest.length > 1) {
          let k = rest.length - 1;
          while (k > 1 && this.width(rest.slice(0, k), size, bold) > w) k--;
          out.push(rest.slice(0, k)); rest = rest.slice(k);
        }
        line = rest;
      }
      out.push(line);
    }
    return out.length ? out : [""];
  }
  get W() { return A4[0] - 2 * M; }
  newPage(first: boolean) {
    this.page = this.doc.addPage(A4);
    this.y = A4[1] - M;
    if (this.spec.stamp) {
      const s = this.spec.stamp.toUpperCase();
      const size = 64, tw = this.f.enB.widthOfTextAtSize(s, size);
      this.page.drawText(s, { x: A4[0] / 2 - (tw / 2) * Math.cos(Math.PI / 6), y: A4[1] / 2 - (tw / 2) * Math.sin(Math.PI / 6), size, font: this.f.enB, color: RED, opacity: 0.1, rotate: degrees(30) });
    }
    if (first) this.letterhead(); else this.shortHead();
  }
  letterhead() {
    const s = this.spec, L = s.lang;
    let ly = this.y;
    if (this.logo) {
      const h = 40, w = (this.logo.width / this.logo.height) * h;
      this.page.drawImage(this.logo, { x: M, y: ly - h, width: w, height: h });
      ly -= h + 6;
    }
    const leftW = this.W * 0.55;
    if (L !== "ar") { this.text(s.company.name_en, M, ly - 11, 11, { bold: true }); ly -= 14; }
    if (L !== "en" && s.company.name_ar) { this.text(s.company.name_ar, M, ly - 11, 10.5, { bold: true }); ly -= 14; }
    const b = s.branch;
    const branchName = L === "ar" && b.name_ar ? `فرع ${b.name_ar}` : `${b.name_en} branch${L === "both" && b.name_ar ? ` · فرع ${b.name_ar}` : ""}`;
    for (const t of this.wrap([branchName, b.address, b.emirate].filter(Boolean).join(", ") + (b.phone ? ` · ${b.phone}` : ""), 8.5, leftW)) {
      this.text(t, M, ly - 9, 8.5, { color: INK2 }); ly -= 11;
    }
    if (s.company.trn) { this.text(`${biText(["TRN", "الرقم الضريبي"], L, " ")} ${s.company.trn}`, M, ly - 9, 8.5, { color: INK2 }); ly -= 11; }

    // Title block on the right.
    const rx = M + this.W * 0.5, rw = this.W * 0.5;
    let ry = this.y;
    const title = L === "ar" ? s.title[1] : s.title[0];
    this.text(title, rx, ry - 18, 17, { bold: true, align: "right", w: rw, color: INK }); ry -= 22;
    if (L === "both" && s.title[1]) { this.text(s.title[1], rx, ry - 12, 12, { align: "right", w: rw, color: MUTED }); ry -= 16; }
    this.text(s.docNo, rx, ry - 12, 11.5, { bold: true, align: "right", w: rw, color: RED }); ry -= 16;
    for (const m of s.meta) {
      if (!m.value) continue;
      this.text(`${biText(m.label, L, " ")}: ${m.value}`, rx, ry - 9, 8.5, { align: "right", w: rw, color: INK2 }); ry -= 11.5;
    }
    this.y = Math.min(ly, ry) - 8;
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: M + this.W, y: this.y }, thickness: 1.2, color: RED });
    this.y -= 10;
  }
  shortHead() {
    const s = this.spec;
    this.text(s.lang === "ar" ? s.title[1] : s.title[0], M, this.y - 11, 11, { bold: true });
    this.text(s.docNo, M, this.y - 11, 11, { bold: true, align: "right", w: this.W, color: RED });
    this.y -= 18;
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: M + this.W, y: this.y }, thickness: 0.8, color: LINE });
    this.y -= 10;
  }
  /** Room left above the footer. */
  room() { return this.y - (M + 24); }
  ensure(h: number, beforeBreak?: () => void) {
    if (this.room() >= h) return false;
    this.newPage(false);
    beforeBreak?.();
    return true;
  }
  parties() {
    const s = this.spec, L = s.lang;
    if (!s.parties.length) return;
    const cols = 2, gap = 18, cw = (this.W - gap) / cols;
    for (let i = 0; i < s.parties.length; i += cols) {
      const group = s.parties.slice(i, i + cols);
      const blocks = group.map((p) => ({ label: biText(p.label, L), lines: p.lines.filter(Boolean).flatMap((t) => this.wrap(t, 9, cw - 12)) }));
      const h = Math.max(...blocks.map((b) => 16 + b.lines.length * 11.5)) + 6;
      this.ensure(h);
      blocks.forEach((b, k) => {
        const x = M + k * (cw + gap);
        this.page.drawRectangle({ x, y: this.y - h, width: cw, height: h, color: BAND });
        this.text(b.label, x + 6, this.y - 11, 7.5, { bold: true, color: MUTED });
        b.lines.forEach((t, n) => this.text(t, x + 6, this.y - 23 - n * 11.5, 9, { bold: n === 0, w: cw - 12 }));
      });
      this.y -= h + 8;
    }
  }
  table() {
    const s = this.spec, L = s.lang;
    if (!s.columns.length) return;
    const total = s.columns.reduce((a, c) => a + c.w, 0);
    const ws = s.columns.map((c) => (c.w / total) * this.W);
    const xs = ws.map((_, i) => M + ws.slice(0, i).reduce((a, b) => a + b, 0));
    const pad = 3, size = 8.5;
    const head = () => {
      const hl = s.columns.map((c, i) => {
        const parts = L === "both" ? [c.label[0], c.label[1]] : [L === "ar" ? c.label[1] || c.label[0] : c.label[0]];
        return parts.filter(Boolean).flatMap((p) => this.wrap(p, 7, ws[i] - 2 * pad, true));
      });
      const h = Math.max(...hl.map((l) => l.length)) * 9 + 8;
      this.page.drawRectangle({ x: M, y: this.y - h, width: this.W, height: h, color: rgb(0.11, 0.16, 0.25) });
      hl.forEach((lines, i) => lines.forEach((t, n) => this.text(t, xs[i] + pad, this.y - 11 - n * 9, 7, { bold: true, color: rgb(1, 1, 1), align: s.columns[i].align, w: ws[i] - 2 * pad })));
      this.y -= h;
    };
    this.ensure(40);
    head();
    const draw = (rows: string[][], bold: boolean) => rows.forEach((row, r) => {
      const cells = row.map((v, i) => this.wrap(v ?? "", size, ws[i] - 2 * pad, bold));
      const h = Math.max(...cells.map((c) => c.length)) * 10.5 + 7;
      if (this.ensure(h)) head();
      if (!bold && r % 2 === 1) this.page.drawRectangle({ x: M, y: this.y - h, width: this.W, height: h, color: BAND });
      cells.forEach((lines, i) => lines.forEach((t, n) => this.text(t, xs[i] + pad, this.y - 11 - n * 10.5, size, { bold, align: s.columns[i]?.align, w: ws[i] - 2 * pad })));
      this.y -= h;
      this.page.drawLine({ start: { x: M, y: this.y }, end: { x: M + this.W, y: this.y }, thickness: bold ? 1 : 0.5, color: bold ? INK2 : LINE });
    });
    if (!s.rows.length) draw([[L === "ar" ? "لا توجد بنود" : "No lines", ...s.columns.slice(1).map(() => "")]], false);
    else draw(s.rows, false);
    if (s.footRows?.length) draw(s.footRows, true);
    this.y -= 10;
  }
  totalsAndQr(qr: PDFImage | null) {
    const s = this.spec, L = s.lang;
    const tw = this.W * 0.5, tx = M + this.W - tw;
    const rows = s.totals.map((t) => {
      const size = t.strong ? 9.5 : 8.5;
      const vw = this.width(t.value, size, t.strong) + 10;
      const lines = this.wrap(biText(t.label, L, " "), 8.5, tw - vw - 8, t.strong);
      return { t, size, lines, h: lines.length * 10.5 + 5 };
    });
    const rowsH = rows.reduce((a, r) => a + r.h, 0);
    const qrSize = qr ? 84 : 0;
    const leftW = this.W - tw - 16 - (qr ? qrSize + 10 : 0);
    const words = s.words ? this.wrap(`${biText(["Amount in words", "المبلغ كتابة"], L, " ")}: ${s.words}`, 8.5, leftW) : [];
    if (!rows.length && !qr && !words.length) return;
    const h = Math.max(rowsH, qrSize, words.length * 11) + 4;
    this.ensure(h);
    let ty = this.y;
    for (const r of rows) {
      if (r.t.strong) this.page.drawRectangle({ x: tx, y: ty - r.h, width: tw, height: r.h, color: BAND });
      r.lines.forEach((t, n) => this.text(t, tx + 4, ty - 10.5 - n * 10.5, 8.5, { bold: r.t.strong, color: r.t.strong ? INK : INK2 }));
      this.text(r.t.value, tx, ty - 10.5, r.size, { bold: r.t.strong, align: "right", w: tw - 4 });
      ty -= r.h;
    }
    if (qr) this.page.drawImage(qr, { x: M, y: this.y - qrSize, width: qrSize, height: qrSize });
    const wx = M + (qr ? qrSize + 10 : 0);
    words.forEach((t, n) => this.text(t, wx, this.y - 10 - n * 11, 8.5, { color: INK2 }));
    this.y -= h + 8;
  }
  paragraphs() {
    const s = this.spec, L = s.lang;
    const blocks = [...s.notes.filter((n) => n.text?.trim())];
    const terms = s.terms ? [L !== "ar" ? s.terms.en : "", L !== "en" ? s.terms.ar : ""].filter((t) => t?.trim()) : [];
    for (const n of blocks) {
      const lines = this.wrap(n.text, 8.5, this.W);
      this.ensure(14 + Math.min(lines.length, 3) * 11);
      this.text(biText(n.label, L, " "), M, this.y - 9, 7.5, { bold: true, color: MUTED }); this.y -= 13;
      for (const t of lines) { this.ensure(11); this.text(t, M, this.y - 9, 8.5, { color: INK2 }); this.y -= 11; }
      this.y -= 6;
    }
    if (terms.length) {
      const lines = terms.flatMap((t) => this.wrap(t, 7.5, this.W));
      this.ensure(14 + Math.min(lines.length, 3) * 10);
      this.page.drawLine({ start: { x: M, y: this.y }, end: { x: M + this.W, y: this.y }, thickness: 0.5, color: LINE }); this.y -= 4;
      for (const t of lines) { this.ensure(10); this.text(t, M, this.y - 8, 7.5, { color: MUTED, w: this.W }); this.y -= 10; }
      this.y -= 6;
    }
  }
  signatures() {
    const s = this.spec, L = s.lang;
    if (!s.sign.length) return;
    this.ensure(58);
    this.y -= 34;
    const gap = 24, w = (this.W - gap * (s.sign.length - 1)) / s.sign.length;
    s.sign.forEach((b, i) => {
      const x = M + i * (w + gap);
      this.page.drawLine({ start: { x, y: this.y }, end: { x: x + w, y: this.y }, thickness: 0.7, color: MUTED });
      this.text(biText(b, L, " "), x, this.y - 10, 8, { color: INK2, w });
    });
    this.y -= 18;
  }
  footers() {
    const pages = this.doc.getPages(), n = pages.length;
    pages.forEach((p, i) => {
      this.page = p;
      p.drawLine({ start: { x: M, y: M + 12 }, end: { x: M + this.W, y: M + 12 }, thickness: 0.5, color: LINE });
      this.text(`${this.spec.docNo} · Computer-generated document · Printed by ${this.spec.printedBy} on ${this.spec.printedAt}`, M, M, 7, { color: MUTED });
      this.text(`Page ${i + 1} of ${n}`, M, M, 7, { color: MUTED, align: "right", w: this.W });
    });
  }
}

/** Drops characters a PDF font cannot draw (control characters); keeps new lines only when asked. */
function clean(t: string, keepNewlines = false) {
  const s = String(t ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, " ");
  return (keepNewlines ? s : s.replace(/\n+/g, " ")).replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮]/g, "");
}

const AR = "\\u0600-\\u06FF\\u0750-\\u077F\\uFB50-\\uFDFF\\uFE70-\\uFEFF";
const AR_RUN = new RegExp(`[(\\[]*[${AR}](?:[\\s()\\[\\]\\u060C\\u061B\\u061F:.,/-]*[${AR}])*[)\\]]*`, "g");
/** The first strong character is Arabic: the line reads right to left. */
const rtl = (s: string) => { const m = s.match(new RegExp(`[A-Za-z${AR}]`)); return !!m && ARABIC.test(m[0]); };
/**
 * A small bidi step for mixed English and Arabic text. Each Arabic stretch is drawn as one run (the font shapes it and
 * sets it right to left, so its brackets are swapped); English, numbers and the rest are drawn left to right. The runs
 * are placed left to right, or right to left when the line starts in Arabic.
 */
export function visualRuns(s: string): string[] {
  if (!ARABIC.test(s)) return s ? [s] : [];
  const out: string[] = [];
  let at = 0;
  for (const m of s.matchAll(AR_RUN)) {
    if (m.index! > at) out.push(s.slice(at, m.index));
    out.push(m[0].replace(/[()[\]]/g, (c) => ({ "(": ")", ")": "(", "[": "]", "]": "[" } as Record<string, string>)[c]));
    at = m.index! + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return rtl(s) ? out.reverse() : out;
}

let logoBytes: Buffer | null | undefined;
function loadLogo() {
  if (logoBytes !== undefined) return logoBytes;
  try { logoBytes = fs.readFileSync(path.join(process.cwd(), "public", "sflogo.png")); } catch { logoBytes = null; }
  return logoBytes;
}

export async function renderPdf(spec: PdfSpec): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fb = loadFontBytes();
  const f: Fonts = {
    en: await doc.embedFont(fb["Poppins-400.woff"], { subset: true }), enB: await doc.embedFont(fb["Poppins-600.woff"], { subset: true }),
    ar: await doc.embedFont(fb["DejaVuSans.ttf"], { subset: true }), arB: await doc.embedFont(fb["DejaVuSans-Bold.ttf"], { subset: true }),
  };
  const lb = loadLogo();
  const logo = lb ? await doc.embedPng(lb) : null;
  const qr = spec.qr ? await doc.embedPng(await QRCode.toBuffer(spec.qr, { margin: 1, width: 240 })) : null;
  doc.setTitle(`${spec.title[0]} ${spec.docNo}`);
  doc.setAuthor(spec.company.name_en);
  doc.setSubject(spec.title[0]);
  doc.setCreator("Superfix ERP");
  doc.setProducer("Superfix ERP");
  const w = new Writer(doc, f, logo, spec);
  w.newPage(true);
  w.parties();
  w.table();
  w.totalsAndQr(qr);
  w.paragraphs();
  w.signatures();
  w.footers();
  return doc.save();
}
