-- Create synonym for lib_themes table in workspace schema
-- Description: Creates synonym in workspace schema for transparent access to LIB.lib_themes
-- Created: 2025-10-23

PROMPT ======================================
PROMPT Creating lib_themes synonym in &workspace_schema
PROMPT ======================================

SET SERVEROUTPUT ON;

-- Create synonym under the workspace schema using dynamic SQL
DECLARE
    v_sql VARCHAR2(1000);
    v_count INTEGER;
BEGIN
    -- Create synonym for lib_themes
    v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..lib_themes FOR LIB.lib_themes';
    EXECUTE IMMEDIATE v_sql;
    DBMS_OUTPUT.PUT_LINE('Created synonym &workspace_schema..lib_themes');

    -- Verify the synonym was created
    SELECT COUNT(*) INTO v_count
    FROM dba_synonyms
    WHERE owner = UPPER('&workspace_schema')
      AND UPPER(synonym_name) = 'LIB_THEMES';

    IF v_count = 0 THEN
        DBMS_OUTPUT.PUT_LINE('ERROR: ' || '&workspace_schema' || '.LIB_THEMES synonym not found');
        RAISE_APPLICATION_ERROR(-20001, 'Failed to create lib_themes synonym');
    ELSE
        DBMS_OUTPUT.PUT_LINE('OK: ' || '&workspace_schema' || '.LIB_THEMES synonym exists');
    END IF;
END;
/

PROMPT ✓ lib_themes synonym created successfully
PROMPT ======================================

COMMIT;
