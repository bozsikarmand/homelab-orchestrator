-- Create Network ACL for HIBP (Have I Been Pwned) Pwned Passwords API
-- Description: Allows the workspace schema to make HTTPS calls to api.pwnedpasswords.com
-- Required for lib_hibp_pkg to check passwords against known data breaches
-- Run this script as SYS AS SYSDBA

-- Switch to PDB (required when connecting as SYSDBA via OS auth)
ALTER SESSION SET CONTAINER=&container_name;

PROMPT ======================================
PROMPT Creating Network ACL for HIBP API
PROMPT ======================================

SET SERVEROUTPUT ON SIZE UNLIMITED

-- Grant connect privilege to api.pwnedpasswords.com (HTTPS, port 443)
BEGIN
    DBMS_NETWORK_ACL_ADMIN.APPEND_HOST_ACE(
        host => 'api.pwnedpasswords.com'
        , lower_port => 443
        , upper_port => 443
        , ace => xs$ace_type(
            privilege_list => xs$name_list('http')
            , principal_name => '&workspace_schema'
            , principal_type => xs_acl.ptype_db
        )
    );
    DBMS_OUTPUT.PUT_LINE('Granted HTTP privilege on api.pwnedpasswords.com:443 to &workspace_schema');
EXCEPTION
    WHEN OTHERS THEN
        -- ACL may already exist, ignore duplicate errors
        IF SQLCODE = -24244 THEN
            DBMS_OUTPUT.PUT_LINE('ACL already exists for api.pwnedpasswords.com - skipping');
        ELSE
            DBMS_OUTPUT.PUT_LINE('Warning creating HIBP ACL: ' || SQLERRM);
        END IF;
END;
/

-- Grant resolve privilege (for DNS resolution)
BEGIN
    DBMS_NETWORK_ACL_ADMIN.APPEND_HOST_ACE(
        host => 'api.pwnedpasswords.com'
        , ace => xs$ace_type(
            privilege_list => xs$name_list('resolve')
            , principal_name => '&workspace_schema'
            , principal_type => xs_acl.ptype_db
        )
    );
    DBMS_OUTPUT.PUT_LINE('Granted RESOLVE privilege on api.pwnedpasswords.com to &workspace_schema');
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE = -24244 THEN
            DBMS_OUTPUT.PUT_LINE('Resolve ACL already exists - skipping');
        ELSE
            DBMS_OUTPUT.PUT_LINE('Warning creating resolve ACL: ' || SQLERRM);
        END IF;
END;
/

PROMPT HIBP Network ACL configuration complete
PROMPT ======================================

COMMIT;
