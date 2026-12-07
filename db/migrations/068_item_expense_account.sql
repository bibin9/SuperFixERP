-- Client, 7 Dec ("non-inventory items: select inventory or non-inventory, the fields should change"): a
-- non-inventory item (Non-stock or Service item) can name the expense account its purchases go to. Empty keeps
-- the usual general expense account (or the job's cost of sales when bought for a job). Additive only.
ALTER TABLE item ADD COLUMN expense_account_id uuid REFERENCES account(id);
