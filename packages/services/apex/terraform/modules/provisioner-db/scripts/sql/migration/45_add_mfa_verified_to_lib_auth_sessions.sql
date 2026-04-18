-- Add mfa_verified flag to lib_auth_sessions.
--
-- The lib_authentication_pkg.apex_post_auth flow MERGEs into this table
-- with mfa_verified=true once the user clears the MFA challenge, and
-- lib_mfa_pkg.is_session_mfa_verified queries it on every page request
-- to gate access. The column was missing from the original migration 37.

PROMPT ======================================
PROMPT Adding mfa_verified column to LIB.lib_auth_sessions
PROMPT ======================================

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_tab_columns
   WHERE owner='LIB' AND table_name='LIB_AUTH_SESSIONS' AND column_name='MFA_VERIFIED';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_auth_sessions ADD mfa_verified BOOLEAN DEFAULT FALSE NOT NULL';
    DBMS_OUTPUT.PUT_LINE('  ✓ added mfa_verified BOOLEAN');
  ELSE
    DBMS_OUTPUT.PUT_LINE('  - mfa_verified already exists');
  END IF;
END;
/

COMMIT;
PROMPT ✓ done
