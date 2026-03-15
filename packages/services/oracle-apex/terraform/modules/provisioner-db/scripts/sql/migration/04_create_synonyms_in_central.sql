-- Container context is handled by the calling script
-- The session will already be set to the correct container

SET SERVEROUTPUT ON;

-- Create synonyms under the workspace schema using dynamic SQL to ensure proper qualification
DECLARE
    v_sql VARCHAR2(1000);
BEGIN
    -- Create synonym for lib_users
    v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..lib_users FOR LIB.lib_users';
    EXECUTE IMMEDIATE v_sql;
    DBMS_OUTPUT.PUT_LINE('Created synonym &workspace_schema..lib_users');
    
    -- Create synonym for lib_users_log  
    v_sql := 'CREATE OR REPLACE SYNONYM &workspace_schema..lib_users_log FOR LIB_LOG.lib_users_log';
    EXECUTE IMMEDIATE v_sql;
    DBMS_OUTPUT.PUT_LINE('Created synonym &workspace_schema..lib_users_log');
END;
/

COMMIT;

DECLARE
	v_count INTEGER;
BEGIN
	-- Debug: list workspace schema synonyms
	DBMS_OUTPUT.PUT_LINE('DEBUG: Synonyms owned by ' || '&workspace_schema' || ':');
	FOR rec IN (
		SELECT synonym_name, table_owner, table_name
		FROM   dba_synonyms
		WHERE  owner = UPPER('&workspace_schema')
		ORDER  BY synonym_name
	) LOOP
		DBMS_OUTPUT.PUT_LINE('- ' || rec.synonym_name || ' -> ' || rec.table_owner || '.' || rec.table_name);
	END LOOP;

	-- Verify &workspace_schema..LIB_USERS
	SELECT COUNT(*) INTO v_count
	FROM dba_synonyms
	WHERE owner = UPPER('&workspace_schema')
	  AND UPPER(synonym_name) = 'LIB_USERS';
	IF v_count = 0 THEN
		DBMS_OUTPUT.PUT_LINE('ERROR: ' || '&workspace_schema' || '.LIB_USERS synonym not found');
	ELSE
		DBMS_OUTPUT.PUT_LINE('OK: ' || '&workspace_schema' || '.LIB_USERS synonym exists');
	END IF;

	-- Verify &workspace_schema..LIB_USERS_LOG
	SELECT COUNT(*) INTO v_count
	FROM dba_synonyms
	WHERE owner = UPPER('&workspace_schema')
	  AND UPPER(synonym_name) = 'LIB_USERS_LOG';
	IF v_count = 0 THEN
		DBMS_OUTPUT.PUT_LINE('ERROR: ' || '&workspace_schema' || '.LIB_USERS_LOG synonym not found');
	ELSE
		DBMS_OUTPUT.PUT_LINE('OK: ' || '&workspace_schema' || '.LIB_USERS_LOG synonym exists');
	END IF;
END;
/
