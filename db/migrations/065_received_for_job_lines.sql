-- Client, 5 Dec (HQ-0013): a part bought for a job on a non-stock order line (a non-stock item, or a line typed
-- without an item) was received with no stock, so the store could never issue it and the job stayed on
-- "Issue the parts". From now on such a receipt goes straight to the job line (receivedForJobLine). This brings
-- the parts already received that way onto their job lines, as the receipt would now: issued goes up, the waiting
-- quantity goes down, any stock still held for the line is freed. No stock or ledger change (the cost is already
-- on the job). Invoiced, closed and cancelled jobs, and archived orders, are left as they are.
DO $$
DECLARE r record; sc record; take numeric; back numeric; free_up numeric; left_qty numeric;
BEGIN
  FOR r IN
    SELECT l.id, l.branch_id, l.qty, l.issued_qty, sum(pl.received_qty) rec, string_agg(DISTINCT p.doc_no, ', ') refs
      FROM job_line l JOIN job_card j ON j.id = l.job_card_id
      JOIN po_line pl ON pl.job_line_id = l.id JOIN purchase_order p ON p.id = pl.po_id LEFT JOIN item pi ON pi.id = pl.item_id
     WHERE NOT l.removed AND l.line_type IN ('part','consumable') AND j.status NOT IN ('invoiced','closed','cancelled')
       AND l.issued_qty < l.qty AND pl.received_qty > 0 AND (pl.item_id IS NULL OR pi.item_type IN ('non_stock','service'))
       AND NOT EXISTS (SELECT 1 FROM item si WHERE si.id = l.item_id AND si.item_type = 'service')
       AND NOT EXISTS (SELECT 1 FROM sales_invoice_line s WHERE s.job_line_id = l.id)
       AND NOT EXISTS (SELECT 1 FROM archive_member a WHERE a.tbl = 'purchase_order' AND a.row_id = p.id::text)
     GROUP BY l.id, l.branch_id, l.qty, l.issued_qty
  LOOP
    take := least(r.rec, r.qty - r.issued_qty);
    CONTINUE WHEN take <= 0;
    SELECT * INTO sc FROM stock_commitment WHERE job_line_id = r.id AND status = 'active' FOR UPDATE;
    IF FOUND THEN
      back := greatest(sc.back_ordered - take, 0);
      free_up := least(sc.qty, greatest(take - sc.back_ordered, 0));
      left_qty := sc.qty - free_up;
      IF free_up > 0 THEN
        UPDATE stock_balance SET committed = committed - free_up WHERE item_id = sc.item_id AND branch_id = sc.branch_id;
      END IF;
      IF left_qty <= 0 AND back <= 0 THEN
        UPDATE stock_commitment SET qty = 0, back_ordered = 0, status = 'issued', closed_at = now(), source_type = NULL, source_ref = NULL WHERE id = sc.id;
      ELSE
        UPDATE stock_commitment SET qty = left_qty, back_ordered = back WHERE id = sc.id;
      END IF;
    END IF;
    UPDATE job_line SET issued_qty = issued_qty + take, version = version + 1 WHERE id = r.id;
    IF r.issued_qty + take >= r.qty THEN
      UPDATE part_request SET status = 'issued', closed_at = now(), outcome_note = 'Received for the job on a purchase order'
       WHERE job_line_id = r.id AND status = 'open';
    END IF;
    INSERT INTO audit_log (branch_id, entity, entity_id, action, changes)
    VALUES (r.branch_id, 'job_line', r.id::text, 'received_for_job', jsonb_build_object('qty', take, 'ref', r.refs, 'by', 'migration 065'));
  END LOOP;
END $$;

-- Client, 5 Dec: a job left on "Awaiting parts" after every approved part arrived goes back to Approved (as the
-- stock steps now do), so the job card and the workshop board stop saying "Waiting for parts".
WITH done AS (
  SELECT j.id, j.branch_id FROM job_card j
   WHERE j.status = 'awaiting_parts'
     AND (SELECT h.reason FROM job_status_history h WHERE h.job_card_id = j.id AND h.to_status = 'awaiting_parts' ORDER BY h.at DESC, h.id DESC LIMIT 1) LIKE '%back-ordered%'
     AND NOT EXISTS (SELECT 1 FROM job_line x JOIN stock_commitment sc ON sc.job_line_id = x.id AND sc.status = 'active'
                      WHERE x.job_card_id = j.id AND NOT x.removed AND x.approval_status = 'approved' AND sc.back_ordered > 0)
), upd AS (
  UPDATE job_card j SET status = 'approved', updated_at = now(), version = version + 1 FROM done WHERE j.id = done.id RETURNING j.id, j.branch_id
)
INSERT INTO job_status_history (job_card_id, branch_id, from_status, to_status, reason)
SELECT id, branch_id, 'awaiting_parts', 'approved', 'All parts are here (migration 065)' FROM upd;
