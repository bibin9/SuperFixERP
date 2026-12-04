-- Client list, 4 Dec: the customs Import Declaration Number on purchases from a supplier outside the UAE
-- (imports only). Kept on the purchase order and on the supplier bill; a bill for an order's goods takes the
-- order's number unless one is typed. Optional, so nothing already saved changes.
ALTER TABLE purchase_order ADD COLUMN import_declaration_no text CHECK (import_declaration_no IS NULL OR length(import_declaration_no) <= 40);
ALTER TABLE supplier_bill ADD COLUMN import_declaration_no text CHECK (import_declaration_no IS NULL OR length(import_declaration_no) <= 40);
