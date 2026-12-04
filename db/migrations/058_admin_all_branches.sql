-- Client list, 4 Dec: the Admin works in every branch. Saving a user as Admin on the Users screen already gives one
-- all-branches grant; this puts right any Admin login that still holds the Admin role only at some branches (for
-- example HQ) from older set-ups, so it can create, change and correct transactions at any branch. Nothing else changes.
DO $$
DECLARE r_admin uuid; u record;
BEGIN
  SELECT id INTO r_admin FROM role WHERE is_admin AND active ORDER BY code = 'admin' DESC LIMIT 1;
  IF r_admin IS NULL THEN RETURN; END IF;
  FOR u IN SELECT DISTINCT ubr.user_id FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id
            WHERE r.is_admin AND ubr.branch_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM user_branch_role x JOIN role xr ON xr.id = x.role_id WHERE x.user_id = ubr.user_id AND x.branch_id IS NULL AND xr.is_admin) LOOP
    DELETE FROM user_branch_role WHERE user_id = u.user_id;
    INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES (u.user_id, NULL, r_admin);
    INSERT INTO audit_log (entity, entity_id, action, changes) VALUES ('app_user', u.user_id::text, 'admin_all_branches', '{"by":"migration 058"}'::jsonb);
  END LOOP;
END $$;
