-- UAT, 3 Dec: the branch user can mark a technician's work complete when the technician's phone or tablet is not
-- working. The clock-out is then recorded as made by that user, not by the technician.
ALTER TABLE time_event ADD COLUMN IF NOT EXISTS recorded_by uuid REFERENCES app_user(id);
