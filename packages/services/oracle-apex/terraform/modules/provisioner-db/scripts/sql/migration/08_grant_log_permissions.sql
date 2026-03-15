-- Grant permissions for LIB_LOG schema
-- Run this script as SYS user

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- Grant LIB schema access to LIB_LOG tables (for triggers)
GRANT INSERT ON LIB_LOG.lib_users_log TO LIB;

-- Grant workspace schema access to log tables for reporting and data management
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB_LOG.lib_users_log TO &workspace_schema;

-- Optional: Grant additional privileges if needed
-- GRANT UPDATE, DELETE ON LIB_LOG.lib_users_log TO LIB; -- Usually not needed for audit logs

COMMIT;
