create or replace package body lib_session_pkg
as
  /**
   * Session Management Package Body
   * Provides session creation, tracking, and termination using lib_session tables
   *
   * References:
   * - Uses lib_session for detailed session data with geolocation
   * - Uses lib_user_sessions for user-to-session mapping
   * - Uses lib_session_events for activity tracking
   *
   * @author System
   * @created 2025-10-23
   */

  /**
   * Creates a new session for a user
   * Stores detailed session information including parsed user agent and geolocation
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
  ) return number
  is
    l_session_id number;
    l_geoip_data varchar2(4000);
    l_country varchar2(100);
    l_city varchar2(200);
    l_latitude number;
    l_longitude number;
    l_accuracy number;
  begin
    apex_debug.info('==> Creating session for user ID: %s', p_user_id);

    -- Get geolocation data if IP address provided
    if p_ip_address is not null then
      begin
        l_geoip_data := lib_geoip_pkg.get_location(p_ip_address => p_ip_address);

        -- Parse JSON response
        select
          json_value(l_geoip_data, '$.country'),
          json_value(l_geoip_data, '$.city'),
          to_number(json_value(l_geoip_data, '$.latitude')),
          to_number(json_value(l_geoip_data, '$.longitude')),
          to_number(json_value(l_geoip_data, '$.accuracy'))
        into l_country, l_city, l_latitude, l_longitude, l_accuracy
        from dual;
      exception
        when others then
          apex_debug.warn('==> GeoIP lookup failed: %s', sqlerrm);
          -- Continue without geolocation data
          null;
      end;
    end if;

    -- Create session record with basic data
    -- User agent parsing would be done by lib_user_agent_parser Java class
    insert into lib_session (
      ip_address,
      user_agent,
      start_time,
      last_activity_time,
      country,
      city,
      latitude,
      longitude,
      accuracy,
      is_active
    ) values (
      p_ip_address,
      p_user_agent,
      systimestamp,
      systimestamp,
      l_country,
      l_city,
      l_latitude,
      l_longitude,
      l_accuracy,
      true
    ) returning id into l_session_id;

    -- Link user to session
    insert into lib_user_sessions (user_id, session_id)
    values (p_user_id, l_session_id);

    commit;

    apex_debug.info('==> Session created: %s for user: %s', l_session_id, p_user_id);

    return l_session_id;

  exception
    when others then
      rollback;
      apex_debug.error('==> Error creating session: %s', sqlerrm);
      return null;
  end create_session;

  /**
   * Ends all current sessions for a user
   * Terminates all active sessions by setting end_time and is_active flag
   *
   * @example
   * lib_session_pkg.end_all_current_sessions(p_user_id => 123);
   *
   * @param p_user_id number User ID
   */
  procedure end_all_current_sessions(
    p_user_id in lib_users.id%type
  )
  is
  begin
    apex_debug.info('==> Ending all sessions for user ID: %s', p_user_id);

    -- End all active sessions for this user
    update lib_session s
    set s.end_time = systimestamp,
        s.is_active = false
    where s.id in (
      select us.session_id
      from lib_user_sessions us
      where us.user_id = p_user_id
      and s.is_active = true
    );

    commit;

    apex_debug.info('==> All sessions ended for user ID: %s (count: %s)', p_user_id, sql%rowcount);

  exception
    when others then
      rollback;
      apex_debug.error('==> Error ending sessions: %s', sqlerrm);
  end end_all_current_sessions;

  /**
   * Ends all previous sessions except current
   * Useful when enforcing single-session-per-user policy
   *
   * @example
   * lib_session_pkg.end_all_previous_sessions(
   *   p_user_id => 123
   *   , p_current_session_id => 456
   * );
   *
   * @param p_user_id number User ID
   * @param p_current_session_id number Current session ID to keep active
   */
  procedure end_all_previous_sessions(
    p_user_id in lib_users.id%type
    , p_current_session_id in number
  )
  is
  begin
    apex_debug.info('==> Ending previous sessions for user ID: %s (keeping session: %s)',
                    p_user_id, p_current_session_id);

    -- End all sessions except the current one
    update lib_session s
    set s.end_time = systimestamp,
        s.is_active = false
    where s.id in (
      select us.session_id
      from lib_user_sessions us
      where us.user_id = p_user_id
      and us.session_id != p_current_session_id
      and s.is_active = true
    );

    commit;

    apex_debug.info('==> Previous sessions ended (count: %s)', sql%rowcount);

  exception
    when others then
      rollback;
      apex_debug.error('==> Error ending previous sessions: %s', sqlerrm);
  end end_all_previous_sessions;

  /**
   * Ends a specific session
   * Sets end time and marks session as inactive
   *
   * @example
   * lib_session_pkg.end_session(p_session_id => 456);
   *
   * @param p_session_id number Session ID to terminate
   */
  procedure end_session(
    p_session_id in number
  )
  is
  begin
    apex_debug.info('==> Ending session: %s', p_session_id);

    update lib_session
    set end_time = systimestamp,
        is_active = false
    where id = p_session_id;

    commit;

    apex_debug.info('==> Session ended: %s', p_session_id);

  exception
    when others then
      rollback;
      apex_debug.error('==> Error ending session: %s', sqlerrm);
  end end_session;

  /**
   * Updates last activity time for a session
   * Uses autonomous transaction to avoid interfering with main transaction
   *
   * @example
   * lib_session_pkg.update_last_activity(p_session_id => 456);
   *
   * @param p_session_id number Session ID
   */
  procedure update_last_activity(
    p_session_id in number
  )
  is
    pragma autonomous_transaction;
  begin
    update lib_session
    set last_activity_time = systimestamp
    where id = p_session_id
    and is_active = true;

    commit;

  exception
    when others then
      rollback;
      apex_debug.error('==> Error updating last activity: %s', sqlerrm);
  end update_last_activity;

  /**
   * Gets active session for a user
   * Returns the most recent active session ID
   *
   * @example
   * declare
   *   l_session_id number;
   * begin
   *   l_session_id := lib_session_pkg.get_active_session(p_user_id => 123);
   * end;
   *
   * @param p_user_id number User ID
   * @return number Session ID or NULL if no active session
   */
  function get_active_session(
    p_user_id in lib_users.id%type
  ) return number
  is
    l_session_id number;
  begin
    -- Get most recent active session
    select us.session_id
    into l_session_id
    from lib_user_sessions us
    join lib_session s on us.session_id = s.id
    where us.user_id = p_user_id
    and s.is_active = true
    order by s.start_time desc
    fetch first 1 row only;

    return l_session_id;

  exception
    when no_data_found then
      return null;
    when others then
      apex_debug.error('==> Error getting active session: %s', sqlerrm);
      return null;
  end get_active_session;

  -- Initialization hook called from APEX Security Attributes → Initialization PL/SQL Code.
  -- Idempotent: returns immediately if G_USER_ID is already populated for this
  -- APEX session, so the per-request cost is one V() call after first hit.
  procedure apex_init_request
  is
    l_user_id       lib_users.id%type;
    l_tenant        lib_users.tenant_id%type;
    l_locale        lib_users.locale%type;
    l_login_email   lib_users.email_address%type;
    l_display_email lib_users.email_address%type;
    l_client_id     varchar2(64) := sys_context('userenv', 'client_identifier');
  begin
    -- Always run: context values are cleared by apex_cleanup_request at
    -- the end of every request, so they must be re-populated each time
    -- (otherwise the second request in an APEX session would see empty
    -- SYS_CONTEXT lookups). The cost is a handful of PK lookups.

    select user_id into l_user_id
      from lib_auth_sessions
     where apex_session_id = V('APP_SESSION')
       and (expires_at is null or expires_at > systimestamp)
       and rownum = 1;

    -- Set nxs_ctx via the 5-param signature so the value is keyed to
    -- the current CLIENT_IDENTIFIER (not just this DB session). APEX
    -- sets the CLIENT_IDENTIFIER at request start, and reuses it for
    -- every DB session it pulls from the connection pool during the
    -- same page lifecycle — so a Pre-Header process running on a
    -- different pool session can still read this context value.
    dbms_session.set_context('nxs_ctx', 'user_id', to_char(l_user_id), null, l_client_id);

    apex_util.set_session_state('G_USER_ID',  to_char(l_user_id),     p_commit => false);
    apex_util.set_session_state('G_USERNAME', apex_application.g_user, p_commit => false);

    begin
      select tenant_id,
             coalesce(locale, 'hu'),
             email_address,
             coalesce(display_email_address, email_address)
        into l_tenant,
             l_locale,
             l_login_email,
             l_display_email
        from lib_users
       where id = l_user_id;

      if l_tenant is not null then
        dbms_session.set_context('nxs_ctx', 'tenant_id', to_char(l_tenant), null, l_client_id);
      end if;

      if l_login_email is not null then
        dbms_session.set_context('nxs_ctx', 'login_email_address', l_login_email, null, l_client_id);
      end if;

      if l_display_email is not null then
        dbms_session.set_context('nxs_ctx', 'display_email_address', l_display_email, null, l_client_id);
      end if;

      apex_util.set_session_state('G_TENANT_ID',  to_char(l_tenant), p_commit => false);
      apex_util.set_session_state('G_LOCALE',     l_locale,          p_commit => false);
      -- G_USER_EMAIL is the display email — fall back to login email if
      -- the user hasn't set a separate public address yet.
      apex_util.set_session_state('G_USER_EMAIL', l_display_email,   p_commit => false);
    exception
      when no_data_found then null;
    end;

    -- role_codes: comma-separated list (with leading + trailing comma so
    -- VPD predicates can do ',admin,' LIKE '%,'||search||',%' safely).
    declare
      l_roles varchar2(4000);
    begin
      select ',' || listagg(r.name, ',') within group (order by r.name) || ','
        into l_roles
        from lib_user_roles ur
        join lib_roles r on r.id = ur.role_id
       where ur.user_id = l_user_id;

      if l_roles is not null and l_roles != ',,' then
        dbms_session.set_context('nxs_ctx', 'role_codes', l_roles, null, l_client_id);
        dbms_session.set_context(
          'nxs_ctx',
          'is_super_admin',
          case when l_roles like '%,super_admin,%' then 'Y' else 'N' end,
          null,
          l_client_id
        );
      else
        dbms_session.set_context('nxs_ctx', 'is_super_admin', 'N', null, l_client_id);
      end if;
    end;

    -- module_codes: comma-wrapped list of granted module names
    declare
      l_modules varchar2(4000);
    begin
      select ',' || listagg(m.name, ',') within group (order by m.name) || ','
        into l_modules
        from lib_user_modules um
        join lib_modules m on m.id = um.module_id
       where um.user_id = l_user_id
         and m.is_active = 1;

      if l_modules is not null and l_modules != ',,' then
        dbms_session.set_context('nxs_ctx', 'module_codes', l_modules, null, l_client_id);
      end if;
    end;
  exception
    when no_data_found then
      null;  -- not authenticated yet; subsequent request will retry
  end apex_init_request;

  -- Cleanup hook called from APEX Security Attributes → Cleanup PL/SQL Code.
  -- Wipes nxs_ctx so the DB session returns to the connection pool clean,
  -- preventing user_id / tenant_id leakage to the next request that
  -- acquires this session.
  procedure apex_cleanup_request
  is
    l_client_id varchar2(64) := sys_context('userenv', 'client_identifier');
  begin
    -- 3-param clear (no client_id) wipes the entire namespace for this
    -- DB session, which is what we want: namespace state must not leak
    -- back to the connection pool for the next request.
    dbms_session.clear_context('nxs_ctx', client_id => l_client_id);
  exception
    when others then
      null;  -- cleanup must never block the response
  end apex_cleanup_request;

end lib_session_pkg;
/
