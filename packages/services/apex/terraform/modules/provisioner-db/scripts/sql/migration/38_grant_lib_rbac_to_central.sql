-- Grant RBAC tables to workspace schema + create synonyms
-- Description: Makes LIB RBAC tables transparently accessible from CENTRAL
-- Created: 2026-04-14

PROMPT ======================================
PROMPT Granting RBAC table permissions to &workspace_schema
PROMPT ======================================

GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_roles             TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_permissions       TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_role_permissions  TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_user_roles        TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_user_permissions  TO &workspace_schema;
-- lib_auth_sessions consolidated into lib_session by migration 49 (dropped by 50)

PROMPT ✓ Permissions granted
PROMPT ======================================

SET SERVEROUTPUT ON;

DECLARE
    v_sql   VARCHAR2(1000);
    v_count INTEGER;
    TYPE t_synonyms IS TABLE OF VARCHAR2(100);
    l_synonyms t_synonyms := t_synonyms(
        'lib_roles',
        'lib_permissions',
        'lib_role_permissions',
        'lib_user_roles',
        'lib_user_permissions'
        -- lib_auth_sessions consolidated into lib_session by migration 49
    );
BEGIN
    FOR i IN 1..l_synonyms.COUNT LOOP
        v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..' || l_synonyms(i) ||
                 ' FOR LIB.' || l_synonyms(i);
        EXECUTE IMMEDIATE v_sql;

        SELECT COUNT(*) INTO v_count
        FROM dba_synonyms
        WHERE owner = UPPER('&workspace_schema')
          AND UPPER(synonym_name) = UPPER(l_synonyms(i));

        IF v_count = 0 THEN
            RAISE_APPLICATION_ERROR(-20001, 'Failed to create ' || l_synonyms(i) || ' synonym');
        ELSE
            DBMS_OUTPUT.PUT_LINE('OK: synonym &workspace_schema..' || UPPER(l_synonyms(i)));
        END IF;
    END LOOP;
END;
/

COMMIT;

PROMPT ✓ All RBAC synonyms created successfully
PROMPT ======================================
