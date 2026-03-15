-- Grant permissions on lib_themes_log table to workspace schema
-- Description: Grants SELECT on lib_themes_log to workspace schema for audit access
-- Created: 2025-10-23

PROMPT ======================================
PROMPT Granting permissions on lib_themes_log to &workspace_schema
PROMPT ======================================

-- Grant SELECT and INSERT privileges on lib_themes_log table
-- SELECT for workspace schema to query logs
-- INSERT for LIB schema (needed by the audit trigger)
GRANT SELECT ON LIB_LOG.lib_themes_log TO &workspace_schema;
GRANT INSERT ON LIB_LOG.lib_themes_log TO LIB;

PROMPT ✓ Permissions granted successfully
PROMPT ======================================

COMMIT;
