-- Grant permissions on new tables to workspace schema
-- Description: Grants SELECT, INSERT, UPDATE, DELETE on new MFA and session tables
-- Created: 2025-10-23

PROMPT ======================================
PROMPT Granting permissions on new tables to &workspace_schema
PROMPT ======================================

-- Grant DML privileges on new tables to workspace schema
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_authenticator TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_mfa_auth_types_user TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_token TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_recovery_codes TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_session TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_session_events TO &workspace_schema;
-- lib_user_sessions removed by migration 50 (consolidated into lib_session.user_id)

PROMPT ✓ Permissions granted successfully on all new tables
PROMPT ======================================

COMMIT;
