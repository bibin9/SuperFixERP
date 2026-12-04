-- 063 Client feedback, 4 Dec (second round): brand and account group dropdowns, non-stock purchase lines,
-- and transaction dates on purchase orders and goods received.

-- 1. Brands are picked from a list (Section A #4). The list starts with every brand already typed on a part or a
--    supplier, and common brands; "+ Add new" adds more. Parts keep the brand name as before.
INSERT INTO lookup_value (list, code, name_en, sort)
SELECT 'item_brand', left(trim(both '_' FROM regexp_replace(lower(b), '[^a-z0-9]+', '_', 'g')), 34) || CASE WHEN n > 1 THEN '_' || n ELSE '' END, b, 100
  FROM (SELECT b, row_number() OVER (PARTITION BY left(trim(both '_' FROM regexp_replace(lower(b), '[^a-z0-9]+', '_', 'g')), 34) ORDER BY b) n
          FROM (SELECT DISTINCT btrim(brand) b FROM item WHERE btrim(coalesce(brand, '')) <> '') x
         WHERE trim(both '_' FROM regexp_replace(lower(b), '[^a-z0-9]+', '_', 'g')) <> '') y
ON CONFLICT DO NOTHING;
INSERT INTO lookup_value (list, code, name_en, sort) VALUES
  ('item_brand','toyota_genuine','Toyota Genuine',100), ('item_brand','nissan_genuine','Nissan Genuine',100), ('item_brand','bosch','Bosch',100),
  ('item_brand','denso','Denso',100), ('item_brand','mann','Mann',100), ('item_brand','mobil','Mobil',100), ('item_brand','castrol','Castrol',100),
  ('item_brand','shell','Shell',100), ('item_brand','total','Total',100), ('item_brand','ac_delco','AC Delco',100), ('item_brand','exide','Exide',100),
  ('item_brand','varta','Varta',100), ('item_brand','bridgestone','Bridgestone',100), ('item_brand','michelin','Michelin',100),
  ('item_brand','yokohama','Yokohama',100), ('item_brand','akebono','Akebono',100), ('item_brand','brembo','Brembo',100), ('item_brand','ngk','NGK',100)
ON CONFLICT DO NOTHING;
-- A brand already listed under another spelling of the same name is not added twice.
DELETE FROM lookup_value a USING lookup_value b
 WHERE a.list = 'item_brand' AND b.list = 'item_brand' AND a.code <> b.code AND lower(a.name_en) = lower(b.name_en) AND a.code > b.code
   AND NOT EXISTS (SELECT 1 FROM item i WHERE i.brand = a.name_en);

-- 2. Chart of accounts: the group is picked from a list (Tally's primary groups and every group in use).
INSERT INTO lookup_value (list, code, name_en, sort)
SELECT 'account_group', left(trim(both '_' FROM regexp_replace(lower(g), '[^a-z0-9]+', '_', 'g')), 34), g, 100
  FROM (SELECT DISTINCT btrim(account_group) g FROM account WHERE btrim(account_group) <> ''
        UNION SELECT unnest(ARRAY['Bank accounts','Bank OD accounts','Branch / divisions','Capital account','Cash-in-hand','Current assets','Current liabilities',
          'Deposits (asset)','Direct expenses','Direct incomes','Duties and taxes','Fixed assets','Indirect expenses','Indirect incomes','Investments',
          'Loans (liability)','Loans and advances (asset)','Misc. expenses (asset)','Provisions','Purchase accounts','Reserves and surplus',
          'Sales accounts','Secured loans','Stock-in-hand','Sundry creditors','Sundry debtors','Suspense account','Unsecured loans'])) x
ON CONFLICT DO NOTHING;

-- 3. Non-stock purchase lines (PO second list): a line with no stock item (a description such as "Painting") or a
--    non-stock or service item is received too, without a stock movement, so it can be billed against the order.
ALTER TABLE grn_line ALTER COLUMN item_id DROP NOT NULL;
ALTER TABLE grn_line ADD COLUMN description text;

-- 4. Backdated purchase documents (PO second list): the order date, and the date the goods were received, can be
--    chosen. Journals take that date, and a closed month still refuses them.
ALTER TABLE purchase_order ADD COLUMN doc_date date;
ALTER TABLE purchase_order DISABLE TRIGGER purchase_order_archived_ro; -- filling a new column only
UPDATE purchase_order SET doc_date = (created_at AT TIME ZONE 'Asia/Dubai')::date WHERE doc_date IS NULL;
ALTER TABLE purchase_order ENABLE TRIGGER purchase_order_archived_ro;
ALTER TABLE purchase_order ALTER COLUMN doc_date SET DEFAULT (now() AT TIME ZONE 'Asia/Dubai')::date, ALTER COLUMN doc_date SET NOT NULL;
