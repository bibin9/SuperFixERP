-- UAT, 4 Dec: Procurement (head office) works for every branch: it approves transfer orders between any two branches,
-- and approving one sets the parts aside at the supplying branch. Saving a user as Procurement on the Users screen
-- already gives one all-branches grant; this puts right any Procurement login that still holds the role only at some
-- branches from older set-ups (approving a transfer from another branch then failed). Nothing else changes.
DO $$
DECLARE r_proc uuid; u record;
BEGIN
  SELECT id INTO r_proc FROM role WHERE code = 'procurement' AND active LIMIT 1;
  IF r_proc IS NULL THEN RETURN; END IF;
  FOR u IN SELECT DISTINCT ubr.user_id FROM user_branch_role ubr
            WHERE ubr.role_id = r_proc AND ubr.branch_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM user_branch_role x WHERE x.user_id = ubr.user_id AND x.branch_id IS NULL AND x.role_id = r_proc) LOOP
    DELETE FROM user_branch_role WHERE user_id = u.user_id AND role_id = r_proc;
    INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES (u.user_id, NULL, r_proc);
    INSERT INTO audit_log (entity, entity_id, action, changes) VALUES ('app_user', u.user_id::text, 'procurement_all_branches', '{"by":"migration 059"}'::jsonb);
  END LOOP;
END $$;
