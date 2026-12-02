-- 049 UAT, 2 Dec: picking a customer complaint fills in its standard work. Each complaint already has a suggested
-- service; it can now also list the standard parts (with quantity). Additive only.
CREATE TABLE IF NOT EXISTS complaint_part (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES customer_complaint(id),
  item_id uuid NOT NULL REFERENCES item(id),
  qty numeric(12,3) NOT NULL DEFAULT 1 CHECK (qty > 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (complaint_id, item_id)
);
