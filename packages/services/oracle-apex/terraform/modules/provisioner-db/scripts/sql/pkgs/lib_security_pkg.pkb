create or replace package body lib_security_pkg is
  /**
   * Security Package Body
   * Updated to work with new session table structure (delegates to lib_session_pkg)
   *
   * @author Security Enhancement
   * @created 2025
   */

  -- Check if account is currently locked
  function is_account_locked(
    p_user_id in lib_users.id%type
  ) return boolean
  is
    l_locked_until timestamp with time zone;
  begin
    select account_locked_until
    into l_locked_until
    from lib_users
    where id = p_user_id;

    -- If locked_until is NULL, account is not locked
    if l_locked_until is null then
      return false;
    end if;

    -- If locked_until is in the past, account is no longer locked
    if l_locked_until <= current_timestamp then
      -- Automatically unlock
      update lib_users
      set account_locked_until = null
        , failed_login_count = 0
      where id = p_user_id;

      return false;
    end if;

    -- Account is still locked
    return true;

  exception
    when no_data_found then
      return false;
    when others then
      apex_debug.error('Error checking account lock status for user %s: %s', p_user_id, sqlerrm);
      return false;
  end is_account_locked;

  -- Record login attempt and handle account lockout
  procedure record_login_attempt(
    p_email in lib_users.email_address%type
    , p_user_id in lib_users.id%type
    , p_success in boolean
    , p_ip_address in varchar2 default null
    , p_user_agent in varchar2 default null
    , p_failure_reason in varchar2 default null
  )
  is
    l_failed_count number;
    l_attempt_result varchar2(20);
  begin
    if p_success then
      -- Successful login - reset failed count
      l_attempt_result := 'SUCCESS';

      update lib_users
      set failed_login_count = 0
        , account_locked_until = null
        , last_login_at = systimestamp
        , last_login_ip = p_ip_address
      where id = p_user_id;

    else
      -- Failed login - increment counter
      update lib_users
      set failed_login_count = failed_login_count + 1
      where id = p_user_id
      returning failed_login_count into l_failed_count;

      -- Check if account should be locked
      if l_failed_count >= gc_max_failed_attempts then
        update lib_users
        set account_locked_until = systimestamp + interval '1' minute * gc_lockout_duration_minutes
        where id = p_user_id;

        l_attempt_result := 'LOCKED';

        apex_debug.warn('Account locked for user %s (%s) after %s failed attempts',
                       p_user_id, p_email, l_failed_count);
      else
        l_attempt_result := 'FAILED';
      end if;
    end if;

    -- Log the attempt
    insert into lib_login_attempts (
      user_id
      , email_address
      , attempt_timestamp
      , ip_address
      , user_agent
      , attempt_result
      , failure_reason
    ) values (
      p_user_id
      , p_email
      , systimestamp
      , p_ip_address
      , p_user_agent
      , l_attempt_result
      , p_failure_reason
    );

  exception
    when others then
      apex_debug.error('Error recording login attempt: %s', sqlerrm);
      raise;
  end record_login_attempt;

  -- Manually unlock an account
  procedure unlock_account(
    p_user_id in lib_users.id%type
  )
  is
  begin
    update lib_users
    set account_locked_until = null
      , failed_login_count = 0
    where id = p_user_id;

    apex_debug.info('Account manually unlocked for user %s', p_user_id);

  exception
    when others then
      apex_debug.error('Error unlocking account for user %s: %s', p_user_id, sqlerrm);
      raise;
  end unlock_account;

  -- Add password to history
  procedure add_password_to_history(
    p_user_id in lib_users.id%type
    , p_password_hash in lib_users.password%type
  )
  is
  begin
    insert into lib_password_history (user_id, password_hash)
    values (p_user_id, p_password_hash);

    -- Cleanup old history entries
    cleanup_old_password_history(p_user_id);

  exception
    when others then
      apex_debug.error('Error adding password to history: %s', sqlerrm);
      raise;
  end add_password_to_history;

  -- Check if password is in history
  function is_password_in_history(
    p_user_id in lib_users.id%type
    , p_new_password in varchar2
  ) return boolean
  is
  begin
    -- Get recent password hashes
    for pwd_rec in (
      select password_hash
      from lib_password_history
      where user_id = p_user_id
      order by created_at desc
      fetch first gc_password_history_count rows only
    ) loop
      -- Verify new password against each historical hash
      if lib_crypto_pkg.verify(p_new_password, pwd_rec.password_hash) then
        return true;
      end if;
    end loop;

    return false;

  exception
    when others then
      apex_debug.error('Error checking password history: %s', sqlerrm);
      return false;
  end is_password_in_history;

  -- Remove old password history entries (keep only last N)
  procedure cleanup_old_password_history(
    p_user_id in lib_users.id%type
  )
  is
  begin
    delete from lib_password_history
    where user_id = p_user_id
    and history_id not in (
      select history_id
      from lib_password_history
      where user_id = p_user_id
      order by created_at desc
      fetch first gc_password_history_count rows only
    );

  exception
    when others then
      apex_debug.error('Error cleaning up password history: %s', sqlerrm);
  end cleanup_old_password_history;

  -- Create new session
  -- Delegates to lib_session_pkg for session management
  procedure create_session(
    p_session_id in varchar2
    , p_user_id in lib_users.id%type
    , p_ip_address in varchar2 default null
    , p_user_agent in varchar2 default null
  )
  is
    l_new_session_id number;
    l_active_count number;
    l_oldest_session_id number;
  begin
    -- Check concurrent session limit
    l_active_count := get_active_session_count(p_user_id);

    if l_active_count >= gc_max_concurrent_sessions then
      -- End oldest session
      begin
        select us.session_id
        into l_oldest_session_id
        from lib_user_sessions us
        join lib_session s on us.session_id = s.id
        where us.user_id = p_user_id
        and s.is_active = true
        order by s.last_activity_time asc
        fetch first 1 row only;

        lib_session_pkg.end_session(l_oldest_session_id);
      exception
        when no_data_found then
          null; -- No old sessions to terminate
      end;
    end if;

    -- Delegate to lib_session_pkg to create the session
    l_new_session_id := lib_session_pkg.create_session(
      p_user_id => p_user_id
      , p_ip_address => p_ip_address
      , p_user_agent => p_user_agent
    );

    apex_debug.info('Session created: %s for user: %s', l_new_session_id, p_user_id);

  exception
    when others then
      apex_debug.error('Error creating session: %s', sqlerrm);
      raise;
  end create_session;

  -- Update session activity (refresh timeout)
  -- Delegates to lib_session_pkg
  procedure update_session_activity(
    p_session_id in varchar2
  )
  is
  begin
    lib_session_pkg.update_last_activity(to_number(p_session_id));

  exception
    when others then
      apex_debug.error('Error updating session activity: %s', sqlerrm);
  end update_session_activity;

  -- Terminate a session
  -- Delegates to lib_session_pkg
  procedure terminate_session(
    p_session_id in varchar2
    , p_reason in varchar2 default 'LOGOUT'
  )
  is
  begin
    lib_session_pkg.end_session(to_number(p_session_id));
    apex_debug.info('Session terminated: %s (reason: %s)', p_session_id, p_reason);

  exception
    when others then
      apex_debug.error('Error terminating session: %s', sqlerrm);
  end terminate_session;

  -- Terminate all sessions for a user
  -- Delegates to lib_session_pkg
  procedure terminate_user_sessions(
    p_user_id in lib_users.id%type
    , p_reason in varchar2 default 'PASSWORD_CHANGED'
  )
  is
  begin
    lib_session_pkg.end_all_current_sessions(p_user_id);
    apex_debug.info('Terminated all sessions for user %s (reason: %s)', p_user_id, p_reason);

  exception
    when others then
      apex_debug.error('Error terminating user sessions: %s', sqlerrm);
      raise;
  end terminate_user_sessions;

  -- Cleanup expired sessions
  -- Uses new session table structure
  procedure cleanup_expired_sessions
  is
    l_deleted_count number;
  begin
    update lib_session
    set is_active = false
      , end_time = systimestamp
    where is_active = true
    and last_activity_time < systimestamp - interval '1' minute * gc_session_timeout_minutes;

    l_deleted_count := sql%rowcount;

    if l_deleted_count > 0 then
      apex_debug.info('Cleaned up %s expired sessions', l_deleted_count);
    end if;

  exception
    when others then
      apex_debug.error('Error cleaning up expired sessions: %s', sqlerrm);
  end cleanup_expired_sessions;

  -- Get count of active sessions for a user
  -- Uses new session table structure
  function get_active_session_count(
    p_user_id in lib_users.id%type
  ) return number
  is
    l_count number;
  begin
    select count(*)
    into l_count
    from lib_user_sessions us
    join lib_session s on us.session_id = s.id
    where us.user_id = p_user_id
    and s.is_active = true
    and s.last_activity_time > systimestamp - interval '1' minute * gc_session_timeout_minutes;

    return l_count;

  exception
    when others then
      apex_debug.error('Error getting active session count: %s', sqlerrm);
      return 0;
  end get_active_session_count;

  -- Check if password is expired
  function is_password_expired(
    p_user_id in lib_users.id%type
  ) return boolean
  is
    l_expires_at timestamp with time zone;
  begin
    select password_expires_at
    into l_expires_at
    from lib_users
    where id = p_user_id;

    -- If no expiry set, password doesn't expire
    if l_expires_at is null then
      return false;
    end if;

    -- Check if expired
    return (l_expires_at <= current_timestamp);

  exception
    when no_data_found then
      return false;
    when others then
      apex_debug.error('Error checking password expiry: %s', sqlerrm);
      return false;
  end is_password_expired;

  -- Set password expiry date
  procedure set_password_expiry(
    p_user_id in lib_users.id%type
    , p_days_until_expiry in number default gc_password_expiry_days
  )
  is
  begin
    update lib_users
    set password_changed_at = systimestamp
      , password_expires_at = systimestamp + interval '1' day * p_days_until_expiry
    where id = p_user_id;

  exception
    when others then
      apex_debug.error('Error setting password expiry: %s', sqlerrm);
      raise;
  end set_password_expiry;

end lib_security_pkg;
/
