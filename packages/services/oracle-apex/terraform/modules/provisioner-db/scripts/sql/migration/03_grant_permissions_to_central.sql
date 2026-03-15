-- Grant permissions from LIB to workspace schema
-- Run this script as SYS user

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- Grant SELECT, INSERT, UPDATE, DELETE privileges on lib_users table to workspace schema
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_users TO &workspace_schema;

-- NOTE: Permissions for lib_users_log table will be granted in script 08_grant_log_permissions.sql
-- after the LIB_LOG schema and tables are created

-- Optional: Grant EXECUTE on any packages/procedures you might create in LIB
-- GRANT EXECUTE ON LIB.your_package_name TO &workspace_schema;

COMMIT;
