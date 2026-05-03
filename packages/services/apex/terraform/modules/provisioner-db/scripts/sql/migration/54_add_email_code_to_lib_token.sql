-- Migration script: Add email short-code support to lib_token
-- Description:
--   Adds apex_session_id (used by send_mfa_email_link) and short_code
--   (6-digit numeric code for manual entry on Page 4) columns to LIB.lib_token.
--   The short_code enables users to enter a code from the email instead of
--   clicking a link.
-- Created: 2026-04-30
-- Schema: LIB

PROMPT ======================================
PROMPT Adding apex_session_id and short_code to lib_token
PROMPT ======================================

DECLARE
  l_cnt NUMBER;
BEGIN
  -- Add apex_session_id if missing (used by existing send_mfa_email_link)
  SELECT COUNT(*) INTO l_cnt
  FROM dba_tab_cols
  WHERE owner = 'LIB' AND table_name = 'LIB_TOKEN' AND column_name = 'APEX_SESSION_ID';

  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_token ADD apex_session_id NUMBER';
    DBMS_OUTPUT.PUT_LINE('  ✓ added apex_session_id');
  ELSE
    DBMS_OUTPUT.PUT_LINE('  - apex_session_id already exists');
  END IF;

  -- Add short_code if missing
  SELECT COUNT(*) INTO l_cnt
  FROM dba_tab_cols
  WHERE owner = 'LIB' AND table_name = 'LIB_TOKEN' AND column_name = 'SHORT_CODE';

  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_token ADD short_code VARCHAR2(6)';
    EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_token_short_code ON LIB.lib_token(short_code, is_active, expires_on)';
    DBMS_OUTPUT.PUT_LINE('  ✓ added short_code + index');
  ELSE
    DBMS_OUTPUT.PUT_LINE('  - short_code already exists');
  END IF;
END;
/

PROMPT ✓ lib_token columns updated successfully
PROMPT ======================================
