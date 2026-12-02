-- 048 Users and roles clean-up (UAT, 2 Dec). The client found the Users screen confusing with the demo logins
-- and old roles on it. cleanup_users_to_four_roles() leaves only the Admin login, the logins made from HR and
-- the four roles:
--   * every role except Admin, Branch user, Technician and Procurement is deleted, or archived (hidden) when
--     approval history still points at it;
--   * every login except the Admin (username p_keep) and active HR employees with a login role is deleted, or
--     switched off and archived (hidden) when it has history (invoices, approvals, audit log, sign-ins...);
--   * HR employees keep their login with only the role from their designation at their HR branch;
--   * the four roles get their agreed screens and field rights again (consolidate_to_four_roles()).
-- It is only called on UAT, once, by scripts/uat-users-cleanup.ts; never by a migration.

ALTER TABLE app_user ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE role ADD COLUMN IF NOT EXISTS archived_at timestamptz;


-- Every HR employee gets a login automatically (UAT, 2 Dec), not only technicians. The role comes from the
-- designation (login_role on the Designations master, set below from the name and changeable by HR):
-- technician, branch_user (at the HR branch) or procurement (all branches). 'none' = no login (accountant,
-- HR officer, driver, helper...). Admin is never given automatically. Name, mobile, e-mail and branch come
-- from the HR file; the Admin only sets a password or a PIN.
CREATE OR REPLACE FUNCTION default_login_role(p_code text, p_name text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_code IN ('TECH','SR-TECH','FOREMAN') OR p_name ~* '(technician|mechanic|foreman|electrician|painter|denter|tinsmith|tyre|tire)' THEN 'technician'
    WHEN p_code = 'STORE' OR p_name ~* '(store|stock|purchas|procure|parts|warehouse)' THEN 'procurement'
    WHEN p_code IN ('ADVISOR','BM') OR p_name ~* '(advisor|adviser|manager|reception|cashier|supervisor|coordinator|front ?desk)' THEN 'branch_user'
    ELSE 'none' END;
$$;
ALTER TABLE designation ADD COLUMN IF NOT EXISTS login_role text CHECK (login_role IN ('none','technician','branch_user','procurement'));
UPDATE designation SET login_role = default_login_role(code, name_en) WHERE login_role IS NULL;
-- A new designation gets the role its name suggests unless HR picks one.
CREATE OR REPLACE FUNCTION designation_login_role_default() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.login_role IS NULL OR NEW.login_role = '' THEN NEW.login_role := default_login_role(NEW.code, NEW.name_en); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS designation_login_role ON designation;
CREATE TRIGGER designation_login_role BEFORE INSERT OR UPDATE ON designation FOR EACH ROW EXECUTE FUNCTION designation_login_role_default();

CREATE OR REPLACE FUNCTION ensure_employee_login(p_employee uuid, p_by uuid) RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE
  e employee%ROWTYPE;
  v_role text;
  v_role_id uuid;
  v_branch uuid;
  v_user uuid;
  v_base text;
  v_name text;
  n int := 1;
BEGIN
  SELECT * INTO e FROM employee WHERE id = p_employee;
  IF NOT FOUND OR e.status <> 'active' OR e.designation_id IS NULL THEN RETURN NULL; END IF;
  SELECT login_role INTO v_role FROM designation WHERE id = e.designation_id;
  IF v_role IS NULL OR v_role = 'none' THEN RETURN e.user_id; END IF;
  SELECT id INTO v_role_id FROM role WHERE code = v_role AND active;
  IF v_role_id IS NULL THEN RETURN e.user_id; END IF;
  v_branch := CASE WHEN v_role = 'procurement' THEN NULL ELSE e.branch_id END;
  v_user := e.user_id;
  IF v_user IS NULL THEN
    v_base := coalesce(nullif(regexp_replace(lower(e.emp_no), '[^a-z0-9._-]', '', 'g'), ''), 'user');
    v_name := v_base;
    WHILE EXISTS (SELECT 1 FROM app_user WHERE username = v_name) LOOP
      n := n + 1;
      v_name := v_base || '-' || n;
    END LOOP;
    INSERT INTO app_user (username, full_name, mobile, email, password_hash, default_branch_id, created_by, updated_by)
    VALUES (v_name, e.first_name || ' ' || e.last_name, e.mobile, e.email,
            crypt(encode(gen_random_bytes(24), 'hex'), gen_salt('bf', 10)), e.branch_id, p_by, p_by)
    RETURNING id INTO v_user;
    UPDATE employee SET user_id = v_user WHERE id = e.id;
  END IF;
  -- A login the Admin switched off stays off.
  IF EXISTS (SELECT 1 FROM app_user WHERE id = v_user AND (status <> 'active' OR archived_at IS NOT NULL)) THEN RETURN v_user; END IF;
  IF NOT EXISTS (SELECT 1 FROM user_branch_role WHERE user_id = v_user AND (branch_id IS NOT DISTINCT FROM v_branch OR branch_id IS NULL)) THEN
    INSERT INTO user_branch_role (user_id, branch_id, role_id) VALUES (v_user, v_branch, v_role_id);
  END IF;
  RETURN v_user;
END
$fn$;

-- The technician-only version (migration 032) now covers every employee.
CREATE OR REPLACE FUNCTION ensure_technician_login(p_employee uuid, p_by uuid) RETURNS uuid LANGUAGE sql AS $$
  SELECT ensure_employee_login(p_employee, p_by);
$$;

CREATE OR REPLACE FUNCTION cleanup_users_to_four_roles(p_keep text, p_drop text[] DEFAULT '{}') RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  keep_ids uuid[];
  techs uuid[];
  u record;
  r record;
  n_del int := 0; n_off int := 0; n_tech int := 0; n_rdel int := 0; n_roff int := 0;
  r_admin uuid;
BEGIN
  PERFORM consolidate_to_four_roles();
  SELECT id INTO r_admin FROM role WHERE code = 'admin';
  IF r_admin IS NULL THEN RAISE EXCEPTION 'no admin role'; END IF;

  -- Who stays: the named Admin login; if there is none, every active Admin, so nobody is locked out.
  keep_ids := ARRAY(SELECT id FROM app_user WHERE username = lower(p_keep) AND status = 'active');
  IF cardinality(keep_ids) = 0 THEN
    keep_ids := ARRAY(SELECT DISTINCT ubr.user_id FROM user_branch_role ubr JOIN app_user a ON a.id = ubr.user_id
                       WHERE ubr.role_id = r_admin AND a.status = 'active');
  END IF;
  IF cardinality(keep_ids) = 0 THEN RAISE EXCEPTION 'no active admin login to keep'; END IF;
  -- The kept login is the Admin for every branch and nothing else.
  DELETE FROM user_branch_role WHERE user_id = ANY(keep_ids);
  INSERT INTO user_branch_role (user_id, branch_id, role_id) SELECT k, NULL, r_admin FROM unnest(keep_ids) k;

  -- Active HR employees keep (or get) their login, rebuilt from HR: the role from their designation at their
  -- HR branch (all branches for procurement) and nothing else.
  techs := ARRAY(SELECT e.user_id FROM employee e JOIN designation d ON d.id = e.designation_id
                  WHERE e.status = 'active' AND e.user_id IS NOT NULL AND d.login_role <> 'none' AND NOT (e.user_id = ANY(keep_ids))
                    AND NOT EXISTS (SELECT 1 FROM app_user x WHERE x.id = e.user_id AND x.username = ANY(p_drop)));
  -- Demo logins (p_drop) go even when an HR record points at them; the HR link stays on the switched-off login,
  -- so no new login is made for that record later.
  UPDATE app_user SET status = 'disabled', archived_at = coalesce(archived_at, now()) WHERE username = ANY(p_drop) AND NOT (id = ANY(keep_ids));
  DELETE FROM user_branch_role WHERE user_id IN (SELECT id FROM app_user WHERE username = ANY(p_drop) AND NOT (id = ANY(keep_ids)));
  DELETE FROM user_branch_role WHERE user_id = ANY(techs);
  UPDATE app_user SET status = 'active', archived_at = NULL WHERE id = ANY(techs);
  PERFORM ensure_employee_login(e.id, NULL) FROM employee e JOIN designation d ON d.id = e.designation_id
    WHERE e.status = 'active' AND d.login_role <> 'none' AND (e.user_id IS NULL OR NOT (e.user_id = ANY(keep_ids)));
  techs := ARRAY(SELECT e.user_id FROM employee e JOIN designation d ON d.id = e.designation_id
                  WHERE e.status = 'active' AND e.user_id IS NOT NULL AND d.login_role <> 'none' AND NOT (e.user_id = ANY(keep_ids)));
  n_tech := cardinality(techs);

  -- Everyone else: delete if nothing points at them, else switch off and hide.
  FOR u IN SELECT id FROM app_user WHERE NOT (id = ANY(keep_ids)) AND NOT (id = ANY(techs)) LOOP
    DELETE FROM user_branch_role WHERE user_id = u.id;
    UPDATE session SET revoked_at = now() WHERE user_id = u.id AND revoked_at IS NULL;
    BEGIN
      DELETE FROM session WHERE user_id = u.id;
      DELETE FROM app_user WHERE id = u.id;
      n_del := n_del + 1;
    EXCEPTION WHEN foreign_key_violation OR raise_exception THEN
      UPDATE app_user SET status = 'disabled', archived_at = coalesce(archived_at, now()), pin_hash = NULL WHERE id = u.id;
      DELETE FROM user_branch_role WHERE user_id = u.id;
      n_off := n_off + 1;
    END;
  END LOOP;

  -- Roles: only the four stay. Any approval step still on another role goes to the Admin first.
  UPDATE workflow_step SET approver_role_id = r_admin
   WHERE approver_role_id IN (SELECT id FROM role WHERE code NOT IN ('admin','branch_user','technician','procurement'));
  UPDATE workflow_step SET escalate_role_id = r_admin
   WHERE escalate_role_id IN (SELECT id FROM role WHERE code NOT IN ('admin','branch_user','technician','procurement'));
  FOR r IN SELECT id FROM role WHERE code NOT IN ('admin','branch_user','technician','procurement') LOOP
    BEGIN
      DELETE FROM role WHERE id = r.id;
      n_rdel := n_rdel + 1;
    EXCEPTION WHEN foreign_key_violation OR raise_exception THEN
      UPDATE role SET active = false, archived_at = coalesce(archived_at, now()) WHERE id = r.id;
      n_roff := n_roff + 1;
    END;
  END LOOP;
  UPDATE role SET active = true, archived_at = NULL WHERE code IN ('admin','branch_user','technician','procurement');

  RETURN jsonb_build_object('users_deleted', n_del, 'users_switched_off', n_off, 'employee_logins', n_tech,
                            'admins_kept', cardinality(keep_ids), 'roles_deleted', n_rdel, 'roles_archived', n_roff);
END
$fn$;
