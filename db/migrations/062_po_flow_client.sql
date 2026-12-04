-- 062 Purchase order feedback from the client (4 Dec).
-- 1. An advance paid to a supplier can name the purchase order it is for. The money stays on the supplier's
--    account (on_account) until it is used against that order's bill, as any payment on account.
ALTER TABLE supplier_payment ADD COLUMN po_id uuid REFERENCES purchase_order(id);
CREATE INDEX supplier_payment_po ON supplier_payment (po_id) WHERE po_id IS NOT NULL;

-- 2. A saved voucher can be edited: the corrected voucher replaces it. The old one is kept, marked "amended",
--    and points to the voucher that replaced it; a posted one is reversed when the correction is posted.
ALTER TABLE voucher DROP CONSTRAINT voucher_status_check,
  ADD CONSTRAINT voucher_status_check CHECK (status IN ('pending_approval','posted','rejected','amended'));
ALTER TABLE voucher ADD COLUMN amends_id uuid REFERENCES voucher(id), ADD COLUMN amended_by_id uuid REFERENCES voucher(id),
  ADD COLUMN reversal_journal_id uuid REFERENCES journal(id), ADD COLUMN amended_at timestamptz;
-- One correction at a time for a voucher.
CREATE UNIQUE INDEX voucher_one_amendment ON voucher (amends_id) WHERE amends_id IS NOT NULL AND status <> 'rejected';
