create or replace package body lib_session_pkg
as
  /**
   * Session Management Package Body
   * Single-table model: every column lives on LIB.lib_session. The
   * apex_session_id, user_id, expires_at and mfa_verified columns were
   * added by migration 49; lib_auth_sessions and lib_user_sessions were
   * dropped by migration 50.
   *
   * @author System
   * @created 2025-10-23, refactored 2026-04-24
   */

  function create_session(
    p_user_id         in lib_users.id%type
    , p_ip_address      in varchar2
    , p_user_agent      in varchar2
    , p_apex_session_id in number   default null
    , p_expires_at      in timestamp default null
    , p_mfa_verified    in boolean   default false
  ) return number
  is
    l_session_id number;
    l_geoip_data varchar2(4000);
    l_country      varchar2(100);
    l_city         varchar2(200);
    l_latitude     number;
    l_longitude    number;
    l_accuracy     number;
    l_continent    varchar2(30);
    l_subdivision  varchar2(100);
    l_postal       varchar2(10);
    l_time_zone    varchar2(50);
    l_expires      timestamp := nvl(p_expires_at, systimestamp + interval '12' hour);
  begin
    apex_debug.info('==> Creating session for user ID: %s, apex_session_id: %s',
                    p_user_id, p_apex_session_id);

    if p_ip_address is not null then
      begin
        l_geoip_data := lib_geoip_pkg.get_location(p_ip_address => p_ip_address);
        select
          json_value(l_geoip_data, '$.country'),
          json_value(l_geoip_data, '$.city'),
          to_number(json_value(l_geoip_data, '$.latitude')),
          to_number(json_value(l_geoip_data, '$.longitude')),
          to_number(json_value(l_geoip_data, '$.accuracy')),
          json_value(l_geoip_data, '$.continent'),
          json_value(l_geoip_data, '$.subdivision'),
          json_value(l_geoip_data, '$.postal_code'),
          json_value(l_geoip_data, '$.time_zone')
        into l_country, l_city, l_latitude, l_longitude, l_accuracy,
             l_continent, l_subdivision, l_postal, l_time_zone
        from dual;
      exception
        when others then
          apex_debug.warn('==> GeoIP lookup failed: %s', sqlerrm);
      end;
    end if;

    -- Idempotent on apex_session_id when supplied: re-running create_session
    -- for the same APEX session updates the existing row (e.g. Stage 1
    -- partial → Stage 2 fully authenticated).
    if p_apex_session_id is not null then
      begin
        select id into l_session_id
          from lib_session
         where apex_session_id = p_apex_session_id;

        update lib_session
           set user_id            = p_user_id
             , ip_address         = nvl(p_ip_address,  ip_address)
             , user_agent         = nvl(p_user_agent,  user_agent)
             , authenticated_at   = systimestamp
             , expires_at         = l_expires
             , mfa_verified       = p_mfa_verified
             , last_activity_time = systimestamp
             , is_active          = true
             , end_time           = null
             , country            = nvl(l_country,     country)
             , city               = nvl(l_city,        city)
             , latitude           = nvl(l_latitude,    latitude)
             , longitude          = nvl(l_longitude,   longitude)
             , accuracy           = nvl(l_accuracy,    accuracy)
             , continent_name     = nvl(l_continent,   continent_name)
             , subdivision_1_name = nvl(l_subdivision, subdivision_1_name)
             , postal_code        = nvl(l_postal,      postal_code)
             , time_zone          = nvl(l_time_zone,   time_zone)
         where id = l_session_id;
        commit;
        apex_debug.info('==> Session updated: %s for apex_session_id: %s',
                        l_session_id, p_apex_session_id);
        return l_session_id;
      exception
        when no_data_found then
          null;  -- fall through to insert
      end;
    end if;

    insert into lib_session (
      apex_session_id,
      user_id,
      ip_address,
      user_agent,
      authenticated_at,
      expires_at,
      mfa_verified,
      start_time,
      last_activity_time,
      country,
      city,
      latitude,
      longitude,
      accuracy,
      continent_name,
      subdivision_1_name,
      postal_code,
      time_zone,
      is_active
    ) values (
      p_apex_session_id,
      p_user_id,
      p_ip_address,
      p_user_agent,
      systimestamp,
      l_expires,
      p_mfa_verified,
      systimestamp,
      systimestamp,
      l_country,
      l_city,
      l_latitude,
      l_longitude,
      l_accuracy,
      l_continent,
      l_subdivision,
      l_postal,
      l_time_zone,
      true
    ) returning id into l_session_id;

    commit;
    apex_debug.info('==> Session created: %s for user: %s', l_session_id, p_user_id);
    return l_session_id;

  exception
    when others then
      rollback;
      apex_debug.error('==> Error creating session: %s', sqlerrm);
      return null;
  end create_session;

  procedure set_mfa_verified(
    p_apex_session_id in number
  )
  is
  begin
    update lib_session
       set mfa_verified = true
     where apex_session_id = p_apex_session_id;
    commit;
  end set_mfa_verified;

  procedure set_browser_info(
    p_apex_session_id in number
    , p_browser_name    in varchar2 default null
    , p_browser_version in varchar2 default null
    , p_engine_name     in varchar2 default null
    , p_os_name         in varchar2 default null
    , p_os_version      in varchar2 default null
    , p_os_version_name in varchar2 default null
    , p_platform_type   in varchar2 default null
  )
  is
  begin
    update lib_session
       set browser_name    = nvl(p_browser_name,    browser_name)
         , browser_version = nvl(p_browser_version, browser_version)
         , engine_name     = nvl(p_engine_name,     engine_name)
         , os_name         = nvl(p_os_name,         os_name)
         , os_version      = nvl(p_os_version,      os_version)
         , os_version_name = nvl(p_os_version_name, os_version_name)
         , platform_type   = nvl(p_platform_type,   platform_type)
     where apex_session_id = p_apex_session_id;
    commit;
  end set_browser_info;

  procedure end_all_current_sessions(
    p_user_id in lib_users.id%type
  )
  is
  begin
    update lib_session
       set end_time   = systimestamp
         , expires_at = systimestamp
         , is_active  = false
     where user_id   = p_user_id
       and is_active = true;
    commit;
    apex_debug.info('==> All sessions ended for user ID: %s (count: %s)',
                    p_user_id, sql%rowcount);
  exception
    when others then
      rollback;
      apex_debug.error('==> Error ending sessions: %s', sqlerrm);
  end end_all_current_sessions;

  procedure end_all_previous_sessions(
    p_user_id                  in lib_users.id%type
    , p_current_apex_session_id  in number
  )
  is
  begin
    update lib_session
       set end_time   = systimestamp
         , expires_at = systimestamp
         , is_active  = false
     where user_id           = p_user_id
       and is_active         = true
       and (apex_session_id is null
            or apex_session_id != p_current_apex_session_id);
    commit;
    apex_debug.info('==> Previous sessions ended for user ID: %s (count: %s, kept apex_session_id: %s)',
                    p_user_id, sql%rowcount, p_current_apex_session_id);
  exception
    when others then
      rollback;
      apex_debug.error('==> Error ending previous sessions: %s', sqlerrm);
  end end_all_previous_sessions;

  procedure end_session(
    p_session_id in number
  )
  is
  begin
    update lib_session
       set end_time   = systimestamp
         , expires_at = systimestamp
         , is_active  = false
     where id = p_session_id;
    commit;
  exception
    when others then
      rollback;
      apex_debug.error('==> Error ending session: %s', sqlerrm);
  end end_session;

  procedure update_last_activity(
    p_session_id in number
  )
  is
    pragma autonomous_transaction;
  begin
    update lib_session
       set last_activity_time = systimestamp
     where id        = p_session_id
       and is_active = true;
    commit;
  exception
    when others then
      rollback;
      apex_debug.error('==> Error updating last activity: %s', sqlerrm);
  end update_last_activity;

  function get_active_session(
    p_user_id in lib_users.id%type
  ) return number
  is
    l_session_id number;
  begin
    select id into l_session_id
      from lib_session
     where user_id   = p_user_id
       and is_active = true
     order by start_time desc
     fetch first 1 row only;
    return l_session_id;
  exception
    when no_data_found then return null;
    when others then
      apex_debug.error('==> Error getting active session: %s', sqlerrm);
      return null;
  end get_active_session;

  procedure apex_init_request
  is
    l_user_id       lib_users.id%type;
    l_session_id    lib_session.id%type;
    l_tenant        lib_users.tenant_id%type;
    l_locale        lib_users.locale%type;
    l_login_email   lib_users.email_address%type;
    l_display_email lib_users.email_address%type;
    l_client_id     varchar2(64) := sys_context('userenv', 'client_identifier');
  begin
    select id, user_id into l_session_id, l_user_id
      from lib_session
     where apex_session_id = V('APP_SESSION')
       and is_active       = true
       and (expires_at is null or expires_at > systimestamp)
       and rownum          = 1;

    -- Log the page hit + bump last activity. AJAX / on-demand requests
    -- don't carry an APP_PAGE_ID; skip them so the event log only
    -- captures full page renders.
    if V('APP_PAGE_ID') is not null then
      begin
        insert into lib_session_events(session_id, page, action, creation_time)
        values (
          l_session_id,
          coalesce(V('APP_PAGE_ALIAS'), V('APP_PAGE_ID')),
          apex_lang.message('NXS_EVENT_PAGE_VIEW'),
          systimestamp
        );
        update lib_session set last_activity_time = systimestamp where id = l_session_id;
      exception when others then
        apex_debug.warn('lib_session_pkg.apex_init_request log: %s', sqlerrm);
      end;
    end if;

    dbms_session.set_context('nxs_ctx', 'user_id', to_char(l_user_id), null, l_client_id);

    apex_util.set_session_state('G_USER_ID',  to_char(l_user_id),     p_commit => false);
    apex_util.set_session_state('G_USERNAME', apex_application.g_user, p_commit => false);

    begin
      select tenant_id,
             locale,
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
      apex_util.set_session_state('G_USER_EMAIL', l_display_email,   p_commit => false);
      -- Drive apex_lang.message() off the user's preferred locale. The app's
      -- p_flow_language_derived_from is 'SESSION', so this controls what
      -- language all message lookups resolve to for the rest of the request.
      if l_locale is not null then
        apex_util.set_session_lang(p_lang => l_locale);
      end if;
    exception
      when no_data_found then null;
    end;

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
      null;
  end apex_init_request;

  procedure apex_cleanup_request
  is
    l_client_id varchar2(64) := sys_context('userenv', 'client_identifier');
  begin
    dbms_session.clear_context('nxs_ctx', client_id => l_client_id);
  exception
    when others then
      null;
  end apex_cleanup_request;

  procedure apex_terminate_session(
    p_apex_session_id in number
  )
  is
    l_current_user_id lib_users.id%type := to_number(V('G_USER_ID'));
    l_target_user_id  lib_users.id%type;
  begin
    if l_current_user_id is null then
      lib_errors_pkg.raise(p_code => lib_errors_pkg.c_no_current_user);
    end if;

    if p_apex_session_id = V('APP_SESSION') then
      return;
    end if;

    begin
      select user_id into l_target_user_id
        from lib_session
       where apex_session_id = p_apex_session_id;
    exception
      when no_data_found then
        return;
    end;

    if l_target_user_id != l_current_user_id then
      lib_errors_pkg.raise(p_code => lib_errors_pkg.c_permission_denied);
    end if;

    update lib_session
       set end_time   = systimestamp
         , expires_at = systimestamp
         , is_active  = false
     where apex_session_id = p_apex_session_id
       and user_id         = l_current_user_id;
    commit;
  exception
    when others then
      apex_debug.error('==> lib_session_pkg.apex_terminate_session error: %s', sqlerrm);
      raise;
  end apex_terminate_session;

end lib_session_pkg;
/
