-- Cancel or withdraw an enquiry, quotation or job card (UAT, 2 Dec): the reasons come from the lost/cancel
-- reason pick list, so add the everyday ones for a document that should not go ahead.
INSERT INTO lookup_value (list, code, name_en, sort) VALUES
  ('lost_reason', 'changed_mind', 'Customer changed their mind', 5),
  ('lost_reason', 'mistake', 'Entered by mistake', 6),
  ('lost_reason', 'duplicate', 'Duplicate of another document', 7)
ON CONFLICT (list, code) DO NOTHING;
