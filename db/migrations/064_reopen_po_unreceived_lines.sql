-- Client, 4 Dec (HQ-PO-26-00010): before migration 063, a free-text or non-stock line was skipped when goods
-- were received, so an order could be marked "received" while that line (e.g. "Painting") was never received
-- or billed. Such orders go back to "partly received", so the open line can now be received and billed.
-- Archived orders are left as they are (read only).
UPDATE purchase_order p SET status = 'partly_received', version = version + 1
 WHERE p.status = 'received'
   AND EXISTS (SELECT 1 FROM po_line l WHERE l.po_id = p.id AND l.received_qty < l.qty)
   AND NOT EXISTS (SELECT 1 FROM archive_member a WHERE a.tbl = 'purchase_order' AND a.row_id = p.id::text);
