-- Create synonyms for new tables in workspace schema
-- Description: Creates synonyms in workspace schema for transparent access to new LIB tables
-- Created: 2025-10-23

PROMPT ======================================
PROMPT Creating synonyms for new tables in &workspace_schema
PROMPT ======================================

SET SERVEROUTPUT ON;

-- Create synonyms under the workspace schema using dynamic SQL
DECLARE
    v_sql VARCHAR2(1000);
    v_count INTEGER;
    TYPE t_synonyms IS TABLE OF VARCHAR2(100);
    l_synonyms t_synonyms := t_synonyms(
        'lib_authenticator',
        'lib_mfa_auth_types_user',
        'lib_token',
        'lib_recovery_codes',
        'lib_session',
        'lib_session_events'
        -- lib_user_sessions removed by migration 50 (consolidated into lib_session.user_id)
    );
BEGIN
    FOR i IN 1..l_synonyms.COUNT LOOP
        -- Create synonym
        v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..' || l_synonyms(i) ||
                 ' FOR LIB.' || l_synonyms(i);
        EXECUTE IMMEDIATE v_sql;
        DBMS_OUTPUT.PUT_LINE('Created synonym &workspace_schema..' || l_synonyms(i));

        -- Verify the synonym was created
        SELECT COUNT(*) INTO v_count
        FROM dba_synonyms
        WHERE owner = UPPER('&workspace_schema')
          AND UPPER(synonym_name) = UPPER(l_synonyms(i));

        IF v_count = 0 THEN
            DBMS_OUTPUT.PUT_LINE('ERROR: ' || '&workspace_schema' || '.' || UPPER(l_synonyms(i)) || ' synonym not found');
            RAISE_APPLICATION_ERROR(-20001, 'Failed to create ' || l_synonyms(i) || ' synonym');
        ELSE
            DBMS_OUTPUT.PUT_LINE('OK: ' || '&workspace_schema' || '.' || UPPER(l_synonyms(i)) || ' synonym exists');
        END IF;
    END LOOP;
END;
/

PROMPT ✓ All synonyms created successfully
PROMPT ======================================

COMMIT;
