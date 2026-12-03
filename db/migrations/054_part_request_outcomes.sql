-- UAT, 3 Dec (third report): a technician's part request that was never quoted gets a clear outcome instead of
-- staying "Not approved yet" after the car has left. Two outcomes are added; nothing already recorded changes:
--   not_needed: not required on this visit (closed, kept for history)
--   follow_up:  follow up separately, for example on a later visit; owned by the person who chose it
ALTER TABLE part_request DROP CONSTRAINT IF EXISTS part_request_status_check;
ALTER TABLE part_request ADD CONSTRAINT part_request_status_check
  CHECK (status IN ('open','issued','needs_quote','cancelled','not_needed','follow_up'));
ALTER TABLE part_request ADD COLUMN IF NOT EXISTS outcome_note text;
ALTER TABLE part_request ADD COLUMN IF NOT EXISTS follow_up_by uuid REFERENCES app_user(id);
ALTER TABLE part_request ADD COLUMN IF NOT EXISTS follow_up_at timestamptz;
