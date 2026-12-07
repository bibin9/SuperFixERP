import crypto from "node:crypto";
import { receiptAction } from "@/app/actions-billing";
import { PaymentLines, type PayMethod } from "./PaymentLines";
import type { LedgerChoice } from "./IntoLedger";

/**
 * The payment form of an invoice: on the invoice page and, client 5 Dec, in the Take payment popup on the job
 * card, so the cashier never leaves the job card. back is where the user returns after saving (the job card).
 */
export function PaymentForm({ invoiceId, open, methods, cardTypes, back, id = "payment-form", button = true, ledgers }: {
  invoiceId: string; open: string; methods: PayMethod[]; cardTypes: { code: string; name_en: string }[]; back?: string; id?: string; button?: boolean; ledgers?: LedgerChoice[];
}) {
  return (
    <form action={receiptAction} id={id} style={{ marginTop: 10 }}>
      <input type="hidden" name="invoice_id" value={invoiceId} /><input type="hidden" name="idempotency_key" value={crypto.randomUUID()} />
      {back && <input type="hidden" name="$back" value={back} />}
      <PaymentLines methods={methods} cardTypes={cardTypes} open={open} ledgers={ledgers} />
      {button && <button className="btn green" style={{ marginTop: 8 }}>Record payment</button>}
      <span className="small muted"> Paying more than is open keeps the rest on the customer&apos;s account.</span>
    </form>
  );
}
