-- UAT 2 Dec 2026: "while I'm creating users in HR as technician, it's not coming for assign".
-- Work is assigned to logins (job_assignment.technician_id -> app_user), and a technician needs one anyway
-- to see My jobs and clock in. So an HR employee whose designation is a technician gets a login with the
-- role Technician at their branch, created and linked automatically. The password is random and unknown:
-- the technician signs in with a PIN on the bay tablet, or the administrator sets a password under Admin, Users.

/** True when a designation means "works on cars" (not foreman: a foreman supervises and passes the quality check). */
CREATE OR REPLACE FUNCTION is_technician_designation(p_designation uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM designation d WHERE d.id = p_designation
                  AND (d.code IN ('TECH','SR-TECH') OR (d.name_en ~* '(technician|mechanic)' AND d.name_en !~* 'foreman')));
$$;

/**
 * Gives an active HR technician a login with the role Technician at the employee's branch.
 * Creates the login if the employee has none (user name from the employee number), and adds the role
 * if the login has no role at that branch. A login that already has another role there keeps it.
 * Returns the login id, or NULL when the employee is not an active technician.
 */
CREATE OR REPLACE FUNCTION ensure_technician_login(p_employee uuid, p_by uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  e employee%ROWTYPE;
  v_user uuid;
  v_base text;
  v_name text;
  n int := 1;
BEGIN
  SELECT * INTO e FROM employee WHERE id = p_employee;
  IF NOT FOUND OR e.status <> 'active' OR e.designation_id IS NULL OR NOT is_technician_designation(e.designation_id) THEN
    RETURN NULL;
  END IF;
  v_user := e.user_id;
  IF v_user IS NULL THEN
    v_base := nullif(regexp_replace(lower(e.emp_no), '[^a-z0-9._-]', '', 'g'), '');
    v_base := coalesce(v_base, 'tech');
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
  IF NOT EXISTS (SELECT 1 FROM user_branch_role WHERE user_id = v_user AND branch_id = e.branch_id) THEN
    INSERT INTO user_branch_role (user_id, branch_id, role_id) SELECT v_user, e.branch_id, id FROM role WHERE code = 'technician';
  END IF;
  RETURN v_user;
END;
$$;

-- HR technicians already on file (UAT has some) get their login now.
SELECT ensure_technician_login(e.id, NULL)
  FROM employee e
 WHERE e.status = 'active' AND e.designation_id IS NOT NULL AND is_technician_designation(e.designation_id)
   AND (e.user_id IS NULL OR NOT EXISTS (SELECT 1 FROM user_branch_role ubr WHERE ubr.user_id = e.user_id AND ubr.branch_id = e.branch_id));
