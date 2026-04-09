-- Create workspace schema (e.g., CENTRAL)
-- This schema will hold Java classes, PL/SQL packages, views, and synonyms
-- Run this script as SYSDBA (00_ prefix triggers SYSDBA execution)

-- Switch to PDB (required when connecting as SYSDBA via OS auth)
ALTER SESSION SET CONTAINER=&container_name;

PROMPT ======================================
PROMPT Creating workspace schema: &workspace_schema
PROMPT ======================================

SET SERVEROUTPUT ON SIZE UNLIMITED
SET DEFINE ON

-- Create the workspace user (password provided via substitution variable)
-- Using IF NOT EXISTS pattern to make script idempotent
DECLARE
    v_user_exists NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_user_exists
    FROM dba_users
    WHERE username = UPPER('&workspace_schema');

    IF v_user_exists = 0 THEN
        -- Double-quoted password is REQUIRED — orchestrator-generated base64url
        -- passwords contain - and _ which are illegal in Oracle's unquoted
        -- CREATE USER syntax. See 01_create_lib_schema.sql for the full story.
        EXECUTE IMMEDIATE 'CREATE USER &workspace_schema IDENTIFIED BY "&workspace_password"';
        DBMS_OUTPUT.PUT_LINE('Created user: &workspace_schema');
    ELSE
        -- Update password if user exists
        EXECUTE IMMEDIATE 'ALTER USER &workspace_schema IDENTIFIED BY "&workspace_password"';
        DBMS_OUTPUT.PUT_LINE('User &workspace_schema already exists - updated password');
    END IF;
END;
/

-- Grant basic connection and resource privileges
GRANT CONNECT TO &workspace_schema;
GRANT RESOURCE TO &workspace_schema;

-- Grant privileges for Java classes
GRANT CREATE PROCEDURE TO &workspace_schema;
GRANT CREATE TYPE TO &workspace_schema;

-- Grant privileges for views and synonyms
GRANT CREATE VIEW TO &workspace_schema;
GRANT CREATE SYNONYM TO &workspace_schema;
GRANT CREATE SEQUENCE TO &workspace_schema;
GRANT CREATE TRIGGER TO &workspace_schema;

-- Grant unlimited tablespace
GRANT UNLIMITED TABLESPACE TO &workspace_schema;

-- Grant Java privileges (required for loadjava)
GRANT JAVAUSERPRIV TO &workspace_schema;

-- Grant CREATE SESSION explicitly (sometimes needed)
GRANT CREATE SESSION TO &workspace_schema;

COMMIT;

-- Verify user was created
SELECT username, account_status, created
FROM dba_users
WHERE username = UPPER('&workspace_schema');
