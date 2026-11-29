-- 044 UAT feedback: lines added from a service bundle remember the bundle, so the advisor can remove the
-- whole bundle in one go (or single lines of it) before the customer approves. Additive and nullable:
-- lines added before this change simply have no bundle.
ALTER TABLE job_line ADD COLUMN IF NOT EXISTS bundle_id uuid REFERENCES service_bundle(id);
ALTER TABLE job_line ADD COLUMN IF NOT EXISTS bundle_group uuid;
CREATE INDEX IF NOT EXISTS job_line_bundle_group_idx ON job_line (bundle_group) WHERE bundle_group IS NOT NULL;
