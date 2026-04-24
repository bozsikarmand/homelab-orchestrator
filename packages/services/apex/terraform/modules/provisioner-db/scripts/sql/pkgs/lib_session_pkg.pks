/**
 * Session Management Package
 *
 * Single source of truth for session state: LIB.lib_session.
 * Migration 49 added apex_session_id, user_id, authenticated_at,
 * expires_at and mfa_verified columns onto lib_session, and migration
 * 50 dropped the previously-separate lib_auth_sessions and
 * lib_user_sessions tables. All APEX-binding lookups now hit a single
 * table.
 *
 * @author System
 * @created 2025
 */
create or replace package lib_session_pkg
as

  /**
   * Creates a new session for a user. Inserts one row into LIB.lib_session
   * with both the device-level data (IP, UA, GeoIP) and the APEX-binding
   * data (apex_session_id, expires_at, mfa_verified). Idempotent on the
   * apex_session_id key — re-calls update the existing row in place.
   *
   * @param p_user_id          User ID (FK to lib_users)
   * @param p_ip_address       Client IP address
   * @param p_user_agent       Client user agent string
   * @param p_apex_session_id  APEX session ID (V('APP_SESSION'))
   * @param p_expires_at       Session expiry timestamp (default: now + 12h)
   * @param p_mfa_verified     MFA-verified flag (default FALSE)
   * @return                   lib_session.id of the row that was created
   *                           or updated
   */
  function create_session(
    p_user_id         in lib_users.id%type
    , p_ip_address      in varchar2
    , p_user_agent      in varchar2
    , p_apex_session_id in number   default null
    , p_expires_at      in timestamp default null
    , p_mfa_verified    in boolean   default false
  ) return number;

  /**
   * Marks the lib_session row with the given apex_session_id as MFA
   * verified. Used by lib_mfa_pkg / apex_post_mfa.
   */
  procedure set_mfa_verified(
    p_apex_session_id in number
  );

  /**
   * Persists browser/OS/engine/platform data on an existing lib_session
   * row, identified by its apex_session_id. Called from a Page-0 ajax
   * callback once the client-hint payload arrives from Bowser.js +
   * navigator.userAgentData on the browser. NULL parameters leave the
   * existing column untouched, so the back-end Browscap parse can populate
   * the same fields without overwriting client-hint data and vice versa.
   */
  procedure set_browser_info(
    p_apex_session_id in number
    , p_browser_name    in varchar2 default null
    , p_browser_version in varchar2 default null
    , p_engine_name     in varchar2 default null
    , p_os_name         in varchar2 default null
    , p_os_version      in varchar2 default null
    , p_os_version_name in varchar2 default null
    , p_platform_type   in varchar2 default null
  );

  /**
   * Ends every active session for the given user (including the caller's
   * own current session). Used by sign-everywhere flows.
   */
  procedure end_all_current_sessions(
    p_user_id in lib_users.id%type
  );

  /**
   * Ends every active session for the given user EXCEPT the one matching
   * p_current_apex_session_id (typically V('APP_SESSION')). Used by the
   * "Sign out everywhere except this device" UI.
   *
   * @param p_user_id                  User ID
   * @param p_current_apex_session_id  APEX session ID to KEEP active
   */
  procedure end_all_previous_sessions(
    p_user_id                  in lib_users.id%type
    , p_current_apex_session_id  in number
  );

  /**
   * Ends a specific session by lib_session.id (legacy entry point).
   */
  procedure end_session(
    p_session_id in number
  );

  /**
   * Bumps last_activity_time for the row that matches the given
   * lib_session.id, in an autonomous transaction so it never touches the
   * caller's tx. No-op when the row is already inactive.
   */
  procedure update_last_activity(
    p_session_id in number
  );

  /**
   * Returns the most recent active lib_session.id for the user, or NULL
   * if none. Used by the Page-0 client-hint callback to know which row
   * to enrich.
   */
  function get_active_session(
    p_user_id in lib_users.id%type
  ) return number;

  /**
   * Initialization hook for APEX Security Attributes → Initialization PL/SQL Code.
   * Resolves the current user from lib_session keyed by V('APP_SESSION'),
   * sets the nxs_ctx context variables and the standard G_USER_ID /
   * G_TENANT_ID / G_LOCALE / G_USERNAME / G_USER_EMAIL APEX items.
   */
  procedure apex_init_request;

  /**
   * Cleanup hook — wipes nxs_ctx so the DB session returns to the pool clean.
   */
  procedure apex_cleanup_request;

  /**
   * Terminate a specific authenticated APEX session owned by the CURRENT
   * user. Sets is_active=false, end_time=systimestamp and expires_at=
   * systimestamp on the matching lib_session row, which causes the next
   * apex_verify_session call from that browser to fail and redirect to login.
   *
   * Refuses to terminate the caller's own current session (Sign Out has its
   * own redirect/cleanup flow).
   *
   * Raises via lib_errors_pkg when there's no current user
   * (c_no_current_user) or when the target row is not owned by the caller
   * (c_permission_denied).
   */
  procedure apex_terminate_session(
    p_apex_session_id in number
  );

end lib_session_pkg;
/
