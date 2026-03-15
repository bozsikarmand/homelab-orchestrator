create or replace package lib_security_pkg is
  /**
   * Security Package for Account Lockout, Session Management, and Password Policies
   *
   * @author Security Enhancement
   * @created 2025
   */

  -- Constants for configuration
  gc_max_failed_attempts constant number := 5;           -- Lock account after 5 failed attempts
  gc_lockout_duration_minutes constant number := 30;     -- Lock for 30 minutes
  gc_password_history_count constant number := 5;        -- Remember last 5 passwords
  gc_password_expiry_days constant number := 90;         -- Passwords expire after 90 days
  gc_session_timeout_minutes constant number := 60;      -- Sessions timeout after 60 minutes idle
  gc_max_concurrent_sessions constant number := 3;       -- Max 3 concurrent sessions per user

  -- Account lockout functions
  function is_account_locked(
    p_user_id in lib_users.id%type
  ) return boolean;

  procedure record_login_attempt(
    p_email in lib_users.email_address%type
    , p_user_id in lib_users.id%type
    , p_success in boolean
    , p_ip_address in varchar2 default null
    , p_user_agent in varchar2 default null
    , p_failure_reason in varchar2 default null
  );

  procedure unlock_account(
    p_user_id in lib_users.id%type
  );

  -- Password history functions
  procedure add_password_to_history(
    p_user_id in lib_users.id%type
    , p_password_hash in lib_users.password%type
  );

  function is_password_in_history(
    p_user_id in lib_users.id%type
    , p_new_password in varchar2
  ) return boolean;

  procedure cleanup_old_password_history(
    p_user_id in lib_users.id%type
  );

  -- Session management functions
  procedure create_session(
    p_session_id in varchar2
    , p_user_id in lib_users.id%type
    , p_ip_address in varchar2 default null
    , p_user_agent in varchar2 default null
  );

  procedure update_session_activity(
    p_session_id in varchar2
  );

  procedure terminate_session(
    p_session_id in varchar2
    , p_reason in varchar2 default 'LOGOUT'
  );

  procedure terminate_user_sessions(
    p_user_id in lib_users.id%type
    , p_reason in varchar2 default 'PASSWORD_CHANGED'
  );

  procedure cleanup_expired_sessions;

  function get_active_session_count(
    p_user_id in lib_users.id%type
  ) return number;

  -- Password expiry functions
  function is_password_expired(
    p_user_id in lib_users.id%type
  ) return boolean;

  procedure set_password_expiry(
    p_user_id in lib_users.id%type
    , p_days_until_expiry in number default gc_password_expiry_days
  );

end lib_security_pkg;
/
