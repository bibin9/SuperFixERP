-- 046 Four roles (UAT feedback, 2 Dec). The client works with four roles only:
--   Admin                      head office, everything, approves money and stock documents
--   Branch user                enquiry to invoice at a branch (was service advisor, branch manager and foreman)
--   Technician                 my jobs, clocking, part requests, extra work found
--   Procurement (head office)  suppliers, purchasing, stock and transfers for every branch (was purchasing officer and stock keeper)
-- consolidate_to_four_roles() creates the two new roles, moves every login onto one of the four, points the
-- approval steps at them and switches the old roles off (they stay in the table for history and audit).
-- It is safe to run again. It runs here for an existing database; a new database gets it from the seed.

CREATE OR REPLACE FUNCTION consolidate_to_four_roles() RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  r_admin uuid; r_branch uuid; r_proc uuid; r_tech uuid;
  u record;
BEGIN
  SELECT id INTO r_admin FROM role WHERE code = 'admin';
  IF r_admin IS NULL THEN RETURN; END IF;
  UPDATE role SET active = true, name = 'Admin', home_screen = 'dashboard' WHERE id = r_admin;

  INSERT INTO role (code, name, home_screen, is_admin) VALUES ('technician', 'Technician', 'my-jobs', false) ON CONFLICT (code) DO NOTHING;
  INSERT INTO role (code, name, home_screen, is_admin) VALUES ('branch_user', 'Branch user', 'jobs', false) ON CONFLICT (code) DO NOTHING;
  INSERT INTO role (code, name, home_screen, is_admin) VALUES ('procurement', 'Procurement (head office)', 'stock', false) ON CONFLICT (code) DO NOTHING;
  SELECT id INTO r_tech FROM role WHERE code = 'technician';
  SELECT id INTO r_branch FROM role WHERE code = 'branch_user';
  SELECT id INTO r_proc FROM role WHERE code = 'procurement';
  UPDATE role SET active = true WHERE id IN (r_tech, r_branch, r_proc);

  -- Screen permissions. Admin needs none (it is an admin role).
  -- The technician keeps whatever it has; it only gets the workshop screen if it has nothing.
  DELETE FROM permission WHERE role_id IN (r_branch, r_proc);
  INSERT INTO permission (role_id, screen, action)
  SELECT CASE m.role WHEN 'tech' THEN r_tech WHEN 'branch' THEN r_branch ELSE r_proc END, m.screen, a
    FROM (VALUES
      ('tech','workshop','view'),
      ('branch','customers','view,create,edit,export'), ('branch','jobs','view,create,edit,cancel,export'),
      ('branch','workshop','view,edit'), ('branch','stock','view,create,edit'), ('branch','purchasing','view,create'),
      ('branch','invoices','view,create'), ('branch','approvals','view'), ('branch','reports','view,export'),
      ('proc','customers','view'), ('proc','jobs','view'), ('proc','workshop','view'),
      ('proc','stock','view,create,edit,approve,cancel,export'), ('proc','purchasing','view,create,edit,approve,cancel,export'),
      ('proc','approvals','view,approve'), ('proc','reports','view,export'), ('proc','settings','view')
    ) m(role, screen, actions)
    CROSS JOIN LATERAL unnest(string_to_array(m.actions, ',')) a
  ON CONFLICT DO NOTHING;

  -- Sensitive fields.
  DELETE FROM field_permission WHERE role_id IN (r_branch, r_proc);
  INSERT INTO field_permission (role_id, field_group, level)
  SELECT CASE f.role WHEN 'tech' THEN r_tech WHEN 'branch' THEN r_branch ELSE r_proc END, f.grp, f.lvl
    FROM (VALUES
      ('tech','purchase_cost','hidden'),('tech','margin','hidden'),('tech','selling_price','hidden'),('tech','discount','hidden'),('tech','salary','hidden'),('tech','bank_balance','hidden'),
      ('branch','purchase_cost','hidden'),('branch','margin','hidden'),('branch','selling_price','edit'),('branch','discount','edit'),('branch','salary','hidden'),('branch','bank_balance','hidden'),
      ('proc','purchase_cost','edit'),('proc','margin','view'),('proc','selling_price','edit'),('proc','discount','hidden'),('proc','salary','hidden'),('proc','bank_balance','hidden')
    ) f(role, grp, lvl)
   WHERE EXISTS (SELECT 1 FROM field_group g WHERE g.code = f.grp)
  ON CONFLICT DO NOTHING;

  -- Logins. Head-office roles become one all-branches grant; branch roles are mapped branch by branch.
  FOR u IN SELECT DISTINCT ubr.user_id FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id
            WHERE r.code IN ('owner','accountant','hr_payroll') OR r.is_admin AND r.id <> r_admin LOOP
    DELETE FROM user_branch_role WHERE user_id = u.user_id;
    INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES (u.user_id, NULL, r_admin);
  END LOOP;
  FOR u IN SELECT DISTINCT ubr.user_id FROM user_branch_role ubr JOIN role r ON r.id = ubr.role_id
            WHERE r.code IN ('purchasing','stock_keeper')
              AND NOT EXISTS (SELECT 1 FROM user_branch_role x WHERE x.user_id = ubr.user_id AND x.role_id = r_admin) LOOP
    DELETE FROM user_branch_role WHERE user_id = u.user_id;
    INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES (u.user_id, NULL, r_proc);
  END LOOP;
  UPDATE user_branch_role SET role_id = r_branch WHERE role_id IN (SELECT id FROM role WHERE code IN ('branch_manager','advisor'));
  -- Foremen at Superfix work on cars, so they become technicians and can be assigned work.
  UPDATE user_branch_role SET role_id = r_tech WHERE role_id IN (SELECT id FROM role WHERE code = 'foreman');
  -- Any other custom role left with holders is not touched; it can be changed under Admin, Users.

  -- Approval steps: Admin approves everything, Procurement approves transfers between branches.
  UPDATE workflow_step s SET approver_role_id = CASE WHEN w.doc_type = 'stock_transfer' THEN r_proc ELSE r_admin END,
         approver_role_scope = CASE WHEN s.approver_role_scope = 'line_manager' THEN 'line_manager' ELSE 'any_branch' END
    FROM workflow w
   WHERE w.id = s.workflow_id AND s.approver_role_id IN (SELECT id FROM role WHERE code IN ('owner','branch_manager','accountant','hr_payroll','advisor','foreman','purchasing','stock_keeper'));
  UPDATE workflow_step SET name = regexp_replace(name, '(Supplying branch manager|Branch manager|Head-office finance|Owner|Accountant|^HR$)', 'Admin', 'i')
   WHERE approver_role_id = r_admin AND approver_user_id IS NULL;
  UPDATE workflow_step SET name = 'Procurement (head office)' WHERE approver_role_id = r_proc AND name ~* 'manager';
  -- The same person approving twice in a row adds nothing: switch off a later step with the same approver.
  UPDATE workflow_step s SET enabled = false
   WHERE s.enabled AND s.approver_user_id IS NULL AND s.approver_role_scope <> 'line_manager'
     AND EXISTS (SELECT 1 FROM workflow_step p WHERE p.workflow_id = s.workflow_id AND p.seq < s.seq AND p.enabled
                   AND p.approver_role_id = s.approver_role_id AND p.approver_user_id IS NULL AND p.approver_role_scope <> 'line_manager');
  UPDATE workflow_step SET escalate_role_id = r_admin
   WHERE escalate_role_id IN (SELECT id FROM role WHERE code IN ('owner','branch_manager','accountant','hr_payroll','advisor','foreman','purchasing','stock_keeper'));

  -- Approvals already waiting follow their new approvers.
  UPDATE approval_task t SET approver_role_id = CASE WHEN rq.doc_type = 'stock_transfer' THEN r_proc ELSE r_admin END
    FROM approval_request rq
   WHERE rq.id = t.request_id AND t.status = 'pending'
     AND t.approver_role_id IN (SELECT id FROM role WHERE code IN ('owner','branch_manager','accountant','hr_payroll','advisor','foreman','purchasing','stock_keeper'));
  UPDATE approval_task SET escalate_role_id = r_admin
   WHERE status = 'pending' AND escalate_role_id IN (SELECT id FROM role WHERE code IN ('owner','branch_manager','accountant','hr_payroll','advisor','foreman','purchasing','stock_keeper'));

  -- Settings that name roles.
  UPDATE setting SET value = to_jsonb('admin'::text) WHERE key = 'approvals.escalate_role' AND value #>> '{}' IN ('owner','branch_manager','accountant');
  INSERT INTO setting (key, value, grp, description)
  SELECT v.key, v.val::jsonb, 'Discounts', v.descr FROM (VALUES
    ('discount.max_pct.branch_user', '10', 'Max discount % a branch user can give without Admin approval (per line and per document)'),
    ('discount.max_pct.procurement', '0', 'Max discount % for procurement'),
    ('discount.max_pct.admin', '100', 'Max discount % for the Admin')
  ) v(key, val, descr)
  WHERE NOT EXISTS (SELECT 1 FROM setting s WHERE s.key = v.key AND s.branch_id IS NULL);

  -- The old roles stay for history but can no longer be given to anyone.
  UPDATE role SET active = false
   WHERE code IN ('owner','branch_manager','advisor','foreman','stock_keeper','purchasing','accountant','hr_payroll')
     AND NOT EXISTS (SELECT 1 FROM user_branch_role ubr WHERE ubr.role_id = role.id);
END
$fn$;

SELECT consolidate_to_four_roles();
