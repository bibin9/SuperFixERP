-- UAT, 3 Dec: open job cards showed gaps in their line numbers (1, 3) where a quotation line was declined or a
-- line removed. Each open job card's lines are numbered 1, 2, 3 again; the enquiry's lines that are not on the job
-- follow them, and removed lines go last. Only the numbers shown change.
DO $$
DECLARE j record;
BEGIN
  FOR j IN SELECT id, enquiry_id FROM job_card WHERE status IN ('draft','approved','awaiting_parts','in_progress','quality_check','ready') LOOP
    UPDATE job_line SET line_no = line_no + 100000 WHERE job_card_id = j.id OR (j.enquiry_id IS NOT NULL AND enquiry_id = j.enquiry_id);
    UPDATE job_line l SET line_no = x.n FROM (
      SELECT id, row_number() OVER (ORDER BY job_card_id IS DISTINCT FROM j.id, removed, line_no) n FROM job_line
       WHERE job_card_id = j.id OR (j.enquiry_id IS NOT NULL AND enquiry_id = j.enquiry_id)) x
     WHERE x.id = l.id;
  END LOOP;
END $$;
