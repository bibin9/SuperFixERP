-- 047 UAT walkthrough (2 Dec): enquiry, then quotation, then job card as separate steps.
-- Additive only.
--   job_line.for_request: which part of the customer's request a quoted line answers
--     (e.g. "Inspect suspension" is for "Shock absorber noise").
--   job_card.checked_in_at: when the car was checked in on the job card (odometer plus the check-in record).
--     A job card can now be made before the car arrives; nobody can clock in until it is checked in.
ALTER TABLE job_line ADD COLUMN IF NOT EXISTS for_request text CHECK (for_request IS NULL OR length(for_request) <= 200);
ALTER TABLE job_card ADD COLUMN IF NOT EXISTS checked_in_at timestamptz;
ALTER TABLE job_card ADD COLUMN IF NOT EXISTS checked_in_by uuid;

-- Job cards made before this change always had the car in (the odometer was required), so they count as checked in.
UPDATE job_card SET checked_in_at = created_at WHERE checked_in_at IS NULL;

-- Extra work found by a technician (UAT, 2 Dec): the line made for the report remembers it, so the work is
-- given to the technician who found it as soon as the customer approves it.
ALTER TABLE extra_work_report ADD COLUMN IF NOT EXISTS quoted_line_id uuid REFERENCES job_line(id);

-- The customer gets a message about the extra work only, not the whole quotation again.
INSERT INTO message_template (event, language, body)
SELECT v.event, v.language, v.body FROM (VALUES
  ('extra_work_for_approval', 'en', 'Dear {title} {name}, while working on {plate} (job {job_no}) at Superfix {branch} our technician found more work: {items}. Extra cost AED {amount} incl. VAT. The work you already approved carries on. Tap to approve or decline only this extra work: {link} Or reply YES to approve it.'),
  ('extra_work_for_approval', 'ar', 'عزيزي {title} {name}، أثناء العمل على سيارتك {plate} (أمر العمل {job_no}) في سوبر فكس {branch} وجد الفني أعمالاً إضافية: {items}. التكلفة الإضافية {amount} درهم شامل الضريبة. الأعمال التي وافقت عليها مستمرة. اضغط للموافقة على هذه الأعمال الإضافية فقط أو رفضها: {link} أو أرسل نعم للموافقة.')
) v(event, language, body)
WHERE NOT EXISTS (SELECT 1 FROM message_template t WHERE t.event = v.event AND t.language = v.language);

-- Parts for a job that no branch has (UAT, 2 Dec): a purchase order above this amount (incl. VAT) goes to head office
-- (Procurement) for approval first; at or below it the branch orders from the supplier itself. Admin can change it.
INSERT INTO setting (key, value, grp, description)
SELECT 'purchasing.head_office_limit', to_jsonb('2500'::text), 'Purchasing',
       'A purchase order above this amount in AED (incl. VAT) goes to head office (Procurement) for approval first. At or below it the branch orders the part itself'
WHERE NOT EXISTS (SELECT 1 FROM setting s WHERE s.key = 'purchasing.head_office_limit' AND s.branch_id IS NULL);
