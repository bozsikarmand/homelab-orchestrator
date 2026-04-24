-- HISTORICAL: Originally added mfa_verified to lib_auth_sessions.
-- That table was consolidated into lib_session by migration 49 and dropped
-- by migration 50, so this script is now a no-op. The mfa_verified column
-- now lives on LIB.lib_session (added by migration 49).

PROMPT ======================================
PROMPT Migration 45: lib_auth_sessions table no longer exists (see 49-50)
PROMPT ======================================

DECLARE
  l_tbl NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_tbl FROM dba_tables
   WHERE owner='LIB' AND table_name='LIB_AUTH_SESSIONS';
  IF l_tbl = 0 THEN
    DBMS_OUTPUT.PUT_LINE('  - lib_auth_sessions absent (migration 50 has run); nothing to do');
  ELSE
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
  END IF;
END;
/

COMMIT;
PROMPT ✓ done
