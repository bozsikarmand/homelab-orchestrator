-- Create synonym for lib_themes_log table in workspace schema
-- Description: Creates synonym in workspace schema for transparent access to LIB_LOG.lib_themes_log
-- Created: 2025-10-23

PROMPT ======================================
PROMPT Creating lib_themes_log synonym in &workspace_schema
PROMPT ======================================

SET SERVEROUTPUT ON;

-- Create synonym under the workspace schema using dynamic SQL
DECLARE
    v_sql VARCHAR2(1000);
    v_count INTEGER;
BEGIN
    -- Create synonym for lib_themes_log
    v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..lib_themes_log FOR LIB_LOG.lib_themes_log';
    EXECUTE IMMEDIATE v_sql;
    DBMS_OUTPUT.PUT_LINE('Created synonym &workspace_schema..lib_themes_log');

    -- Verify the synonym was created
    SELECT COUNT(*) INTO v_count
    FROM dba_synonyms
    WHERE owner = UPPER('&workspace_schema')
      AND UPPER(synonym_name) = 'LIB_THEMES_LOG';

    IF v_count = 0 THEN
        DBMS_OUTPUT.PUT_LINE('ERROR: ' || '&workspace_schema' || '.LIB_THEMES_LOG synonym not found');
        RAISE_APPLICATION_ERROR(-20001, 'Failed to create lib_themes_log synonym');
    ELSE
        DBMS_OUTPUT.PUT_LINE('OK: ' || '&workspace_schema' || '.LIB_THEMES_LOG synonym exists');
    END IF;
END;
/

PROMPT ✓ lib_themes_log synonym created successfully
PROMPT ======================================

COMMIT;
