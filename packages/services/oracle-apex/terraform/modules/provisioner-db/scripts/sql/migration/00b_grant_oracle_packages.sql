-- Grant permissions on Oracle built-in packages to workspace schema
-- Description: Grants EXECUTE on DBMS_CRYPTO, UTL_RAW, UTL_URL, UTL_ENCODE
-- These are required for the custom PL/SQL packages to work
-- Run this script as SYS AS SYSDBA BEFORE installing packages

-- Switch to PDB (required when connecting as SYSDBA via OS auth)
ALTER SESSION SET CONTAINER=&container_name;

PROMPT ======================================
PROMPT Granting Oracle built-in package permissions to &workspace_schema
PROMPT ======================================

SET SERVEROUTPUT ON SIZE UNLIMITED
SET DEFINE ON

-- DBMS_CRYPTO - Required for:
-- - lib_crypto_pkg (hash, encrypt, decrypt, mac)
-- - lib_mfa_pkg (randombytes, hash, mac for TOTP)
-- - lib_password_generator_pkg (randombytes)
PROMPT Granting EXECUTE on DBMS_CRYPTO...
GRANT EXECUTE ON SYS.DBMS_CRYPTO TO &workspace_schema;

-- UTL_RAW - Required for:
-- - lib_crypto_pkg (cast_to_raw, cast_to_varchar2, substr, concat)
-- - lib_mfa_pkg (substr for byte operations)
-- - lib_password_generator_pkg (substr for random bytes)
PROMPT Granting EXECUTE on UTL_RAW...
GRANT EXECUTE ON SYS.UTL_RAW TO &workspace_schema;

-- UTL_URL - Required for:
-- - lib_mfa_pkg (escape for TOTP URI generation)
PROMPT Granting EXECUTE on UTL_URL...
GRANT EXECUTE ON SYS.UTL_URL TO &workspace_schema;

-- UTL_ENCODE - Required for:
-- - lib_crypto_pkg (base64_encode, base64_decode)
PROMPT Granting EXECUTE on UTL_ENCODE...
GRANT EXECUTE ON SYS.UTL_ENCODE TO &workspace_schema;

-- DBMS_LOB - Required for:
-- - lib_util_pkg (getlength, createtemporary, converttoblob, converttoclob)
PROMPT Granting EXECUTE on DBMS_LOB...
GRANT EXECUTE ON SYS.DBMS_LOB TO &workspace_schema;

-- DBMS_UTILITY - Required for:
-- - Schema compilation (COMPILE_SCHEMA)
PROMPT Granting EXECUTE on DBMS_UTILITY...
GRANT EXECUTE ON SYS.DBMS_UTILITY TO &workspace_schema;

-- DBMS_OUTPUT - Required for debug output
PROMPT Granting EXECUTE on DBMS_OUTPUT...
GRANT EXECUTE ON SYS.DBMS_OUTPUT TO &workspace_schema;

-- HTP - Required for HTTP output (lib_util_pkg)
PROMPT Granting EXECUTE on HTP...
BEGIN
    EXECUTE IMMEDIATE 'GRANT EXECUTE ON SYS.HTP TO &workspace_schema';
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- OWA_UTIL - Required for MIME headers (lib_util_pkg)
PROMPT Granting EXECUTE on OWA_UTIL...
BEGIN
    EXECUTE IMMEDIATE 'GRANT EXECUTE ON SYS.OWA_UTIL TO &workspace_schema';
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- UTL_HTTP - Required for:
-- - lib_hibp_pkg (fallback HTTP client for HIBP Pwned Passwords API)
PROMPT Granting EXECUTE on UTL_HTTP...
BEGIN
    EXECUTE IMMEDIATE 'GRANT EXECUTE ON SYS.UTL_HTTP TO &workspace_schema';
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

PROMPT Oracle built-in package permissions granted successfully
PROMPT ======================================

COMMIT;
