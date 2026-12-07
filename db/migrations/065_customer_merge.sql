-- Client, 7 Dec: "Merge" on the customer profile. A duplicate customer is merged into the one that is kept:
-- its vehicles, documents and balance move over, and the duplicate is deactivated and points to the one kept.
ALTER TABLE customer ADD COLUMN merged_into uuid REFERENCES customer(id);
ALTER TABLE customer ADD COLUMN merged_at timestamptz;

-- Client, 7 Dec: an advance to a supplier can be paid from any ledger under the Bank accounts and Cash-in-hand groups,
-- not only a registered bank account or petty cash. The ledger used is kept on the payment.
ALTER TABLE supplier_payment ADD COLUMN paid_from_account_id uuid REFERENCES account(id);
