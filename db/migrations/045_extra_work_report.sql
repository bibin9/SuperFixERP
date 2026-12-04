-- 045 UAT feedback: "Found extra work" from the technician. A report only: it alerts the advisor and shows on
-- the job card. It creates no job line and changes no status, so approval, store issue, clocking and billing
-- work exactly as before: the advisor quotes the work under Job lines and the customer approves it.
CREATE TABLE IF NOT EXISTS extra_work_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branch(id),
  job_card_id uuid NOT NULL REFERENCES job_card(id),
  job_line_id uuid REFERENCES job_line(id),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  note text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','quoted','dismissed')),
  reported_by uuid NOT NULL,
  reported_at timestamptz NOT NULL DEFAULT now(),
  handled_by uuid,
  handled_at timestamptz,
  handled_note text,
  CHECK (status = 'open' OR handled_at IS NOT NULL),
  CHECK (status <> 'dismissed' OR handled_note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS extra_work_report_job_idx ON extra_work_report (job_card_id);
CREATE INDEX IF NOT EXISTS extra_work_report_open_idx ON extra_work_report (branch_id) WHERE status = 'open';
ALTER TABLE extra_work_report ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_scope ON extra_work_report;
CREATE POLICY branch_scope ON extra_work_report USING (app_branch_ok(branch_id)) WITH CHECK (app_branch_ok(branch_id));
