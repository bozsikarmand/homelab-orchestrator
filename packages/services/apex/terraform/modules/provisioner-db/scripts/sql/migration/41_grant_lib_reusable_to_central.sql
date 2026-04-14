-- Grant new LIB reusable tables to workspace schema + create synonyms.

PROMPT ======================================
PROMPT Granting LIB reusable tables to &workspace_schema
PROMPT ======================================

GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_tenants         TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_modules         TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_tenant_modules  TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_user_modules    TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_settings        TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_email_templates TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_email_schedules TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_email_logs      TO &workspace_schema;

SET SERVEROUTPUT ON;

DECLARE
    v_sql   VARCHAR2(1000);
    TYPE t_syn IS TABLE OF VARCHAR2(100);
    l_syn t_syn := t_syn(
        'lib_tenants',
        'lib_modules',
        'lib_tenant_modules',
        'lib_user_modules',
        'lib_settings',
        'lib_email_templates',
        'lib_email_schedules',
        'lib_email_logs'
    );
BEGIN
    FOR i IN 1..l_syn.COUNT LOOP
        v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..' || l_syn(i) ||
                 ' FOR LIB.' || l_syn(i);
        EXECUTE IMMEDIATE v_sql;
        DBMS_OUTPUT.PUT_LINE('OK: synonym &workspace_schema..' || UPPER(l_syn(i)));
    END LOOP;
END;
/

COMMIT;

PROMPT ✓ LIB reusable synonyms created in &workspace_schema
