-- Grant EXECUTE permissions on workspace schema packages to LIB schema (Post-Package Load)
-- This script runs AFTER packages are created and grants execute permissions
-- Run this script as SYS user

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- Grant EXECUTE on lib_crypto_pkg to LIB schema
GRANT EXECUTE ON &workspace_schema..lib_crypto_pkg TO LIB;

-- Grant EXECUTE on lib_authentication_pkg to LIB schema
GRANT EXECUTE ON &workspace_schema..lib_authentication_pkg TO LIB;

-- Grant EXECUTE on lib_mfa_pkg to LIB schema
GRANT EXECUTE ON &workspace_schema..lib_mfa_pkg TO LIB;

COMMIT;

PROMPT Granted EXECUTE permissions on &workspace_schema packages to LIB schema (post-package load)
