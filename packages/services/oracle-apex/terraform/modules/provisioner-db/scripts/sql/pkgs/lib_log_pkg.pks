/**
 * Logging Package for Session and User Event Tracking
 * Provides comprehensive logging for sessions and user activities
 *
 * References:
 * - Logs to lib_session table
 * - Logs to lib_session_events table
 *
 * @author System
 * @created 2025
 */
create or replace package lib_log_pkg
as

  /**
   * Logs session data including browser, OS, and location information
   *
   * @example
   * lib_log_pkg.log_session_data(
   *   p_session_id => 123
   *   , p_ip_address => '192.168.1.1'
   *   , p_user_agent => 'Mozilla/5.0...'
   * );
   *
   * @param p_session_id number Session ID to log
   * @param p_ip_address varchar2 Client IP address
   * @param p_user_agent varchar2 Client user agent string
   */
  procedure log_session_data(
    p_session_id in number
    , p_ip_address in varchar2
    , p_user_agent in varchar2
  );

  /**
   * Logs user events and activities
   *
   * @example
   * lib_log_pkg.log_user_events(
   *   p_session_id => 123
   *   , p_page => 'login'
   *   , p_action => 'LOGIN_SUCCESS'
   *   , p_details => 'User logged in successfully'
   * );
   *
   * @param p_session_id number Session ID
   * @param p_page varchar2 Page or module name
   * @param p_action varchar2 Action performed
   * @param p_details varchar2 Additional details
   */
  procedure log_user_events(
    p_session_id in number
    , p_page in varchar2
    , p_action in varchar2
    , p_details in varchar2 default null
  );

end lib_log_pkg;
/
