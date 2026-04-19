-- Add display_email_address column to LIB.lib_users.
--
-- Splits the historical single email_address into two roles:
--   email_address          — login key, immutable, UNIQUE (existing column)
--   display_email_address  — public/display email, mutable from profile
--
-- NULL display_email_address means "fall back to email_address" — no
-- backfill required for existing users; their public email defaults to
-- their login email until they edit it explicitly.

PROMPT ======================================
PROMPT Adding display_email_address to LIB.lib_users
PROMPT ======================================

ALTER SESSION SET CONTAINER = FREEPDB1;

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt
    FROM dba_tab_columns
   WHERE owner = 'LIB'
     AND table_name = 'LIB_USERS'
     AND column_name = 'DISPLAY_EMAIL_ADDRESS';

  IF l_cnt > 0 THEN
    DBMS_OUTPUT.PUT_LINE('LIB.lib_users.display_email_address already exists, skipping');
  ELSE
    EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_users ADD display_email_address VARCHAR2(320)';
    EXECUTE IMMEDIATE q'[COMMENT ON COLUMN LIB.lib_users.display_email_address IS 'Public/display email shown to other users; mutable from profile. NULL means fall back to email_address (the immutable login key).']';
    DBMS_OUTPUT.PUT_LINE('LIB.lib_users.display_email_address added');
  END IF;
END;
/

COMMIT;

PROMPT  display_email_address column ready
