-- Migration script: Consolidate session tracking into lib_session
-- Description:
--   Adds APEX-binding columns (apex_session_id, user_id, authenticated_at,
--   expires_at, mfa_verified) directly to LIB.lib_session so the table can
--   be the single source of truth for session state. Eliminates the need
--   for the separate lib_auth_sessions and lib_user_sessions tables, which
--   are dropped by migration 50.
--
--   Active sessions are kept idempotently (the new columns default to NULL
--   for legacy rows). After this migration runs, lib_session_pkg + the
--   refactored lib_authentication_pkg will populate the new columns at
--   login time.
-- Created: 2026-04-24
-- Schema: LIB

PROMPT ======================================
PROMPT Adding APEX columns to LIB.lib_session
PROMPT ======================================

DECLARE
  PROCEDURE add_col(p_col VARCHAR2, p_ddl VARCHAR2) IS
    l_cnt NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_cnt FROM dba_tab_columns
     WHERE owner='LIB' AND table_name='LIB_SESSION' AND column_name=UPPER(p_col);
    IF l_cnt = 0 THEN
      EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_session ADD ('||p_ddl||')';
      DBMS_OUTPUT.PUT_LINE('  ✓ added '||p_col);
    ELSE
      DBMS_OUTPUT.PUT_LINE('  - '||p_col||' already exists');
    END IF;
  END;
BEGIN
  add_col('APEX_SESSION_ID',  'apex_session_id  NUMBER');
  add_col('USER_ID',          'user_id          NUMBER');
  add_col('AUTHENTICATED_AT', 'authenticated_at TIMESTAMP');
  add_col('EXPIRES_AT',       'expires_at       TIMESTAMP');
  add_col('MFA_VERIFIED',     'mfa_verified     BOOLEAN DEFAULT FALSE NOT NULL');
END;
/

-- Foreign key to lib_users (skip if already present).
DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_constraints
   WHERE owner='LIB' AND constraint_name='FK_LIB_SESSION_USER';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE
      'ALTER TABLE LIB.lib_session ADD CONSTRAINT fk_lib_session_user
         FOREIGN KEY (user_id) REFERENCES LIB.lib_users(id) ON DELETE CASCADE';
    DBMS_OUTPUT.PUT_LINE('  ✓ added FK_LIB_SESSION_USER');
  END IF;
END;
/

-- Indexes for the lookups the refactored packages will issue.
DECLARE
  PROCEDURE add_idx(p_idx VARCHAR2, p_ddl VARCHAR2) IS
    l_cnt NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_cnt FROM dba_indexes
     WHERE owner='LIB' AND index_name=UPPER(p_idx);
    IF l_cnt = 0 THEN
      EXECUTE IMMEDIATE p_ddl;
      DBMS_OUTPUT.PUT_LINE('  ✓ added '||p_idx);
    END IF;
  END;
BEGIN
  -- Hot path: lib_session_pkg.apex_init_request, lib_authentication_pkg.apex_verify_session,
  -- lib_mfa_pkg.is_session_mfa_verified all look up by apex_session_id.
  add_idx('IDX_LIB_SESSION_APEX_SID',
          'CREATE UNIQUE INDEX LIB.idx_lib_session_apex_sid ON LIB.lib_session(apex_session_id)');
  -- get_active_session, end_all_*, Sessions page query
  add_idx('IDX_LIB_SESSION_USER_ACTIVE',
          'CREATE INDEX LIB.idx_lib_session_user_active ON LIB.lib_session(user_id, is_active, expires_at)');
END;
/

COMMIT;
PROMPT ✓ Migration 49 complete
PROMPT ======================================
