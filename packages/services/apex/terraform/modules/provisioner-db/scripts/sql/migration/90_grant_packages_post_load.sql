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

-- Grant EXECUTE on lib_rbac_pkg to LIB schema
GRANT EXECUTE ON &workspace_schema..lib_rbac_pkg TO LIB;

-- Grant EXECUTE on lib_tenant_pkg / lib_settings_pkg / lib_email_pkg to LIB schema
GRANT EXECUTE ON &workspace_schema..lib_tenant_pkg TO LIB;
GRANT EXECUTE ON &workspace_schema..lib_settings_pkg TO LIB;
GRANT EXECUTE ON &workspace_schema..lib_email_pkg TO LIB;

COMMIT;

PROMPT Granted EXECUTE permissions on &workspace_schema packages to LIB schema (post-package load)
