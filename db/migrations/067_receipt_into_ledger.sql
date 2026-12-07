-- Client, 7 Dec (answer to "Bank and Cash ledgers on PO advances only, or also on customer advances?":
-- "Wherever payments are collecting"): a cash or bank-transfer receipt can name the ledger it went into, any
-- account under Bank accounts or Cash-in-hand. Empty keeps the method's usual account (cash drawer, main bank).
ALTER TABLE receipt ADD COLUMN into_account_id uuid REFERENCES account(id);
