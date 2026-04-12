-- Set up the database side of the AI integration. Run as SYSDBA in the PDB.
--
-- This script is idempotent: every step uses CREATE OR REPLACE / IF NOT
-- EXISTS-style logic so re-running it on an already-configured PDB is safe.
--
-- What it does:
--
-- 1. APPEND_HOST_ACE: gives LIB the right to make outbound HTTPS calls to
--    Google's Gemini API endpoint. Without this Oracle blocks UTL_HTTP /
--    APEX_WEB_SERVICE.MAKE_REST_REQUEST with ORA-24247.
--
-- 2. CREATE OR REPLACE DIRECTORY OPENBAO_SECRETS: Oracle filesystem
--    metadata pointing at the directory where the OpenBao Agent renders
--    its templated secrets. Linux ACLs (set by installOpenBaoAgent) make
--    those files readable by the oracle service user, so UTL_FILE can
--    read them via this DIRECTORY object.
--
-- 3. GRANT READ ON DIRECTORY: lets the LIB schema (which owns the
--    application code that calls Gemini) actually open the rendered
--    file via UTL_FILE.

ALTER SESSION SET CONTAINER = FREEPDB1;

-- 1) Network ACL — let LIB call Gemini
DECLARE
    v_count NUMBER;
BEGIN
    -- APPEND_HOST_ACE is idempotent on its own, but wrap in a try/log so
    -- a partial earlier run doesn't kill the whole script.
    DBMS_NETWORK_ACL_ADMIN.APPEND_HOST_ACE(
        host => 'generativelanguage.googleapis.com',
        ace  => xs$ace_type(
            privilege_list => xs$name_list('http', 'http_proxy', 'connect', 'resolve'),
            principal_name => 'LIB',
            principal_type => xs_acl.ptype_db
        )
    );
    DBMS_OUTPUT.PUT_LINE('Network ACL granted to LIB for generativelanguage.googleapis.com');
EXCEPTION
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('Network ACL grant warning: ' || SQLERRM);
END;
/

-- 2) Oracle DIRECTORY pointing at the agent's rendered secrets dir
CREATE OR REPLACE DIRECTORY OPENBAO_SECRETS AS '/var/lib/openbao-agent/rendered';

-- 3) Grant the LIB schema READ on that DIRECTORY so its PL/SQL helper
--    can UTL_FILE.FOPEN files like gemini-api-key
GRANT READ ON DIRECTORY OPENBAO_SECRETS TO LIB;

COMMIT;

-- Verify
SELECT host, lower_port, upper_port, acl
  FROM dba_host_acls
 WHERE host = 'generativelanguage.googleapis.com';

SELECT directory_name, directory_path
  FROM dba_directories
 WHERE directory_name = 'OPENBAO_SECRETS';

SELECT grantee, privilege
  FROM dba_tab_privs
 WHERE table_name = 'OPENBAO_SECRETS' AND grantee = 'LIB';

EXIT;
