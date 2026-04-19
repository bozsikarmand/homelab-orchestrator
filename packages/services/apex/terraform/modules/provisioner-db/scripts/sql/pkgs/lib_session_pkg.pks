/**
 * Session Management Package
 * Provides session creation, tracking, and termination
 *
 * @author System
 * @created 2025
 */
create or replace package lib_session_pkg
as

  /**
   * Creates a new session for a user
   * Logs session data and links user to session
   *
   * @example
   * declare
   *   l_session_id number;
   * begin
   *   l_session_id := lib_session_pkg.create_session(
   *     p_user_id => 123
   *     , p_ip_address => '192.168.1.1'
   *     , p_user_agent => 'Mozilla/5.0...'
   *   );
   * end;
   *
   * @param p_user_id number User ID
   * @param p_ip_address varchar2 Client IP address
   * @param p_user_agent varchar2 Client user agent string
   * @return number Session ID
   */
  function create_session(
    p_user_id in lib_users.id%type
    , p_ip_address in varchar2
    , p_user_agent in varchar2
  ) return number;

  /**
   * Ends all current sessions for a user
   *
   * @example
   * lib_session_pkg.end_all_current_sessions(p_user_id => 123);
   *
   * @param p_user_id number User ID
   */
  procedure end_all_current_sessions(
    p_user_id in lib_users.id%type
  );

  /**
   * Ends all previous sessions except current
   *
   * @example
   * lib_session_pkg.end_all_previous_sessions(
   *   p_user_id => 123
   *   , p_current_session_id => 456
   * );
   *
   * @param p_user_id number User ID
   * @param p_current_session_id number Current session ID to keep
   */
  procedure end_all_previous_sessions(
    p_user_id in lib_users.id%type
    , p_current_session_id in number
  );

  /**
   * Ends a specific session
   *
   * @example
   * lib_session_pkg.end_session(p_session_id => 456);
   *
   * @param p_session_id number Session ID
   */
  procedure end_session(
    p_session_id in number
  );

  /**
   * Updates last activity time for a session
   *
   * @param p_session_id number Session ID
   */
  procedure update_last_activity(
    p_session_id in number
  );

  /**
   * Gets active session for a user
   *
   * @param p_user_id number User ID
   * @return number Session ID or NULL
   */
  function get_active_session(
    p_user_id in lib_users.id%type
  ) return number;

  /**
   * Initialization hook for APEX Security Attributes → Initialization PL/SQL Code.
   * Resolves the current user from lib_auth_sessions (persistent across
   * connection pool DB-session swaps) and populates the standard
   * G_USER_ID / G_TENANT_ID / G_LOCALE / G_USERNAME / G_USER_EMAIL
   * application items. Idempotent — no-op when G_USER_ID is already set
   * for the current APEX session.
   *
   * @example
   * -- In APEX → Edit Security Attributes → Initialization PL/SQL Code:
   * lib_session_pkg.apex_init_request;
   */
  procedure apex_init_request;

  /**
   * Cleanup hook for APEX Security Attributes → Cleanup PL/SQL Code.
   * Currently a no-op extension point. Wired into Security Attributes now
   * so future per-request teardown (VPD context, DB link close, etc.) can
   * be added centrally without revisiting APEX configuration.
   *
   * @example
   * -- In APEX → Edit Security Attributes → Cleanup PL/SQL Code:
   * lib_session_pkg.apex_cleanup_request;
   */
  procedure apex_cleanup_request;

end lib_session_pkg;
/
