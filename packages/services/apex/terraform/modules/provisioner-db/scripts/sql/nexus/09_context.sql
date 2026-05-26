-- Nexus: Application context for secure server-side session state
-- Run as SYSDBA in PDB (FREEPDB1)
--
-- Trusted package: lib_session_pkg (apex_init_request / apex_cleanup_request
-- are wired into APEX → Edit Security Attributes → Initialization /
-- Cleanup PL/SQL Code, and own the per-request set_context / clear_context
-- lifecycle). ACCESSED GLOBALLY + CLIENT_IDENTIFIER keying so the value
-- follows the APEX request across DB sessions pulled from the connection
-- pool (a Pre-Header process running on a different pool session can still
-- read the same context value).
--
-- Attributes populated by lib_session_pkg.apex_init_request:
--   user_id, tenant_id, login_email_address,
--   role_codes (',admin,user,'), module_codes (',theatre,'),
--   is_super_admin ('Y'/'N')

ALTER SESSION SET CONTAINER = FREEPDB1;

CREATE OR REPLACE CONTEXT nxs_ctx USING CENTRAL.lib_session_pkg ACCESSED GLOBALLY;

PROMPT Nexus: nxs_ctx context created (trusted by lib_session_pkg)
EXIT;
