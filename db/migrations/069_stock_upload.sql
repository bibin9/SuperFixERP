-- Client, 7 Dec: bulk stock upload from a template (Stock by branch, Bulk upload). A file is checked first and
-- kept here with the outcome of every line; the stock is loaded only when the user posts the checked file,
-- once. A posted or discarded upload stays as the record of what was loaded and by whom.
CREATE TABLE stock_upload (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branch(id),
  kind text NOT NULL CHECK (kind IN ('opening','receipt')),
  ref text,
  file_name text,
  lines jsonb NOT NULL,
  status text NOT NULL DEFAULT 'checked' CHECK (status IN ('checked','posted','discarded')),
  result jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_by uuid,
  posted_at timestamptz
);
CREATE INDEX stock_upload_branch ON stock_upload (branch_id, created_at DESC);
ALTER TABLE stock_upload ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON stock_upload USING (app_branch_ok(branch_id)) WITH CHECK (app_branch_ok(branch_id));
