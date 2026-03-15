-- Grant permissions on lib_themes table to workspace schema
-- Description: Grants SELECT, INSERT, UPDATE, DELETE on lib_themes to workspace schema
-- Created: 2025-10-23

PROMPT ======================================
PROMPT Granting permissions on lib_themes to &workspace_schema
PROMPT ======================================

-- Grant DML privileges on lib_themes table to workspace schema
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_themes TO &workspace_schema;

PROMPT ✓ Permissions granted successfully
PROMPT ======================================

COMMIT;
