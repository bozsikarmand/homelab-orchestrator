-- Grant permissions on LIB tables to workspace schema for views
-- Description: Grants SELECT on LIB tables so workspace schema views can access them
-- Created: 2025-10-23
-- Updated: 2025-12-30 - Views moved to workspace schema, grants now on underlying tables

PROMPT ======================================
PROMPT Granting SELECT on LIB tables to &workspace_schema for views
PROMPT ======================================

-- Grant SELECT privileges on LIB tables needed by views.
-- lib_user_sessions was consolidated into lib_session.user_id by migration 49
-- (dropped by migration 50), so no grant is needed for it anymore.
GRANT SELECT ON LIB.lib_session TO &workspace_schema;
GRANT SELECT ON LIB.lib_users TO &workspace_schema;
GRANT SELECT ON LIB.lib_session_events TO &workspace_schema;
GRANT SELECT ON LIB.lib_themes TO &workspace_schema;
GRANT SELECT ON LIB.lib_applications TO &workspace_schema;

PROMPT View table permissions granted successfully
PROMPT ======================================

COMMIT;
