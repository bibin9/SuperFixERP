-- 4 Dec: a user who works in every branch (Admin, Procurement) can pick "All branches" in the branch dropdown to see
-- every branch's records together, or one branch to see only that branch's. NULL (not chosen yet) means All branches.
-- The branch picked last still decides where new documents go.
ALTER TABLE session ADD COLUMN IF NOT EXISTS view_all_branches boolean;
