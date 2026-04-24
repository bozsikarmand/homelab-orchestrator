-- Migration script: Drop lib_auth_sessions and lib_user_sessions
-- Description:
--   With migration 49 the apex_session_id, user_id, expires_at and
--   mfa_verified columns now live directly on LIB.lib_session, so the
--   two satellite tables (lib_auth_sessions for APEX-binding and
--   lib_user_sessions for the user↔session join) are redundant.
--
--   IMPACT: every active APEX login is invalidated by this drop. All
--   users will be redirected to the login page on their next request
--   and must re-authenticate. Coordinate the deploy accordingly.
--
--   The package refactor that goes with this migration MUST be deployed
--   together; otherwise lib_authentication_pkg / lib_session_pkg /
--   lib_mfa_pkg / lib_rbac_pkg / lib_security_pkg will fail at compile
--   time when their old lib_auth_sessions / lib_user_sessions references
--   resolve to nothing.
-- Created: 2026-04-24
-- Schema: LIB

PROMPT ======================================
PROMPT Dropping LIB.lib_user_sessions and LIB.lib_auth_sessions
PROMPT ======================================

DECLARE
  PROCEDURE drop_table(p_table VARCHAR2) IS
    l_cnt NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_cnt FROM dba_tables
     WHERE owner='LIB' AND table_name=UPPER(p_table);
    IF l_cnt > 0 THEN
      EXECUTE IMMEDIATE 'DROP TABLE LIB.'||p_table||' CASCADE CONSTRAINTS PURGE';
      DBMS_OUTPUT.PUT_LINE('  ✓ dropped LIB.'||p_table);
    ELSE
      DBMS_OUTPUT.PUT_LINE('  - LIB.'||p_table||' already gone');
    END IF;
  END;
BEGIN
  drop_table('lib_user_sessions');
  drop_table('lib_auth_sessions');
END;
/

-- Drop matching synonyms in the workspace schema. If &workspace_schema is
-- not the bind target (e.g. running this script outside the install path),
-- skip silently.
DECLARE
  PROCEDURE drop_syn(p_syn VARCHAR2) IS
    l_cnt NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_cnt FROM dba_synonyms
     WHERE owner=UPPER('&workspace_schema') AND synonym_name=UPPER(p_syn);
    IF l_cnt > 0 THEN
      EXECUTE IMMEDIATE 'DROP SYNONYM &workspace_schema..'||p_syn;
      DBMS_OUTPUT.PUT_LINE('  ✓ dropped synonym &workspace_schema..'||p_syn);
    ELSE
      DBMS_OUTPUT.PUT_LINE('  - synonym &workspace_schema..'||p_syn||' already gone');
    END IF;
  END;
BEGIN
  drop_syn('lib_user_sessions');
  drop_syn('lib_auth_sessions');
END;
/

COMMIT;
PROMPT ✓ Migration 50 complete
PROMPT ======================================
