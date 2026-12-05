import type { PdfKind } from "@/lib/services/pdf-docs";

/** Export to PDF (client, 5 Dec): downloads the document as a PDF file made on the server. */
export function PdfButton({ kind, id, label = "Download PDF", className = "btn ghost shrink" }: { kind: PdfKind; id: string; label?: string; className?: string }) {
  return <a className={`${className} no-print`} href={`/api/pdf/${kind}/${id}`} download data-pdf={kind}>{label}</a>;
}
