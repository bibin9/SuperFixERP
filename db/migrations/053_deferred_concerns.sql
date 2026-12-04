-- UAT retest, 3 Dec: a customer's concern can be put off to a later visit. The original wording stays in the
-- enquiry's complaints; this list says which of them the customer is not addressing on this visit.
ALTER TABLE enquiry ADD COLUMN IF NOT EXISTS deferred_concerns text[] NOT NULL DEFAULT '{}';
