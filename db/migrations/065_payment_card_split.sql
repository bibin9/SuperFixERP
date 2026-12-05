-- Client, 5 Dec: "Payment record do we need option like cash or card payment?" and "can we connect to POS machine?"
-- Cash, card, bank transfer and cheque already exist (payment_method). Added:
--  * card payments keep the card type and the last 4 digits (the approval code is the receipt reference), so each
--    card payment can be matched to the bank's settlement until the POS terminal itself is linked;
--  * one payment can be split over several methods (part cash, part card). Each part is its own receipt that posts
--    to its own account; split_group ties the parts of one payment together.
ALTER TABLE receipt ADD COLUMN IF NOT EXISTS card_type text;
ALTER TABLE receipt ADD COLUMN IF NOT EXISTS card_last4 text;
ALTER TABLE receipt ADD COLUMN IF NOT EXISTS split_group uuid;
ALTER TABLE receipt DROP CONSTRAINT IF EXISTS receipt_card_last4_check;
ALTER TABLE receipt ADD CONSTRAINT receipt_card_last4_check CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$');
CREATE INDEX IF NOT EXISTS receipt_split_group_idx ON receipt (split_group) WHERE split_group IS NOT NULL;

-- The card types offered on a card payment: an admin pick list (Admin, Master forms, Pick lists, list card_type).
INSERT INTO lookup_value (list, code, name_en, name_ar, sort) VALUES
  ('card_type', 'visa', 'Visa', 'فيزا', 1),
  ('card_type', 'mastercard', 'Mastercard', 'ماستركارد', 2),
  ('card_type', 'amex', 'American Express', 'أمريكان إكسبريس', 3),
  ('card_type', 'unionpay', 'UnionPay', 'يونيون باي', 4),
  ('card_type', 'diners', 'Diners Club', 'داينرز كلوب', 5),
  ('card_type', 'other', 'Other card', 'بطاقة أخرى', 9)
ON CONFLICT DO NOTHING;
