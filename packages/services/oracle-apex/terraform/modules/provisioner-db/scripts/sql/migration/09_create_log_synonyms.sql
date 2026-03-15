-- Create synonyms in workspace schema for log tables
-- Run this script as SYS user

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- Switch to the workspace schema to create synonyms (note: object ownership is based on
-- connected user, so qualify the owner explicitly to create synonyms under the workspace schema)
ALTER SESSION SET CURRENT_SCHEMA = &workspace_schema;

-- Create synonym for lib_users_log table in workspace schema using dynamic SQL
-- This allows workspace schema to query logs as: SELECT * FROM lib_users_log_audit;
DECLARE
    v_sql VARCHAR2(1000);
BEGIN
    v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..lib_users_log_audit FOR LIB_LOG.lib_users_log';
    EXECUTE IMMEDIATE v_sql;
    DBMS_OUTPUT.PUT_LINE('Created synonym &workspace_schema..lib_users_log_audit');
END;
/

-- Create a view in the workspace schema for easier querying
-- Switch to workspace schema to create the view directly there
ALTER SESSION SET CURRENT_SCHEMA = &workspace_schema;

DECLARE
    v_sql VARCHAR2(2000);
BEGIN
    v_sql := 'CREATE OR REPLACE VIEW &workspace_schema..v_lib_users_audit AS
SELECT 
    log_id,
    operation_type,
    operation_timestamp,
    operation_user,
    id as user_id,
    email_address,
    first_name,
    last_name,
    is_user_active,
    is_mfa_active,
    old_values,
    new_values
FROM LIB_LOG.lib_users_log
ORDER BY operation_timestamp DESC';
    EXECUTE IMMEDIATE v_sql;
    DBMS_OUTPUT.PUT_LINE('Created view &workspace_schema..v_lib_users_audit');
END;
/

COMMIT;
