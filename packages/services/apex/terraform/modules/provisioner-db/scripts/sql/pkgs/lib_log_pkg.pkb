create or replace package body lib_log_pkg
as
  /**
   * Logging Package Body
   * Implements session and user event logging
   *
   * @author System
   * @created 2025
   */

  /**
   * Parse a user agent (optionally with Sec-CH-UA-* Client Hints) into
   * browser/OS/platform fields. Backed by YAUAA via lib_user_agent_pkg.
   *
   * Pass any Client Hints you have (read via owa_util.get_cgi_env from
   * HTTP_SEC_CH_UA_*); the rest stay NULL. With all CH NULL, falls back
   * to UA-string-only parsing.
   *
   * Backward-compatible: existing callers passing only the first 6 args
   * keep working — the CH params default to NULL.
   */
  procedure parse_user_agent(
    p_user_agent              in  varchar2
    , p_browser_name          out varchar2
    , p_browser_version       out varchar2
    , p_os_name               out varchar2
    , p_os_version            out varchar2
    , p_platform_type         out varchar2
    , p_sec_ch_ua             in  varchar2 default null
    , p_sec_ch_ua_platform    in  varchar2 default null
    , p_sec_ch_ua_platform_ver in varchar2 default null
    , p_sec_ch_ua_mobile      in  varchar2 default null
    , p_sec_ch_ua_full_ver    in  varchar2 default null
    , p_sec_ch_ua_model       in  varchar2 default null
  )
  is
    l_parsed lib_user_agent_pkg.t_parsed;
  begin
    l_parsed := lib_user_agent_pkg.parse_with_hints(
      p_user_agent              => p_user_agent,
      p_sec_ch_ua               => p_sec_ch_ua,
      p_sec_ch_ua_platform      => p_sec_ch_ua_platform,
      p_sec_ch_ua_platform_ver  => p_sec_ch_ua_platform_ver,
      p_sec_ch_ua_mobile        => p_sec_ch_ua_mobile,
      p_sec_ch_ua_full_ver_list => p_sec_ch_ua_full_ver,
      p_sec_ch_ua_model         => p_sec_ch_ua_model);

    p_browser_name    := l_parsed.browser_name;
    p_browser_version := l_parsed.browser_version;
    p_os_name         := l_parsed.os_name;
    p_os_version      := l_parsed.os_version;
    -- Map YAUAA DeviceClass → legacy 'Mobile'/'Tablet'/'Desktop' bucket.
    p_platform_type := case
      when l_parsed.device_class in ('Phone','Mobile')   then 'Mobile'
      when l_parsed.device_class = 'Tablet'              then 'Tablet'
      when l_parsed.device_class in ('Robot','Hacker')   then l_parsed.device_class
      when l_parsed.device_class is null                 then null
      else 'Desktop'
    end;

  exception
    when others then
      apex_debug.error('==> Error parsing user agent: %s', sqlerrm);
      p_browser_name    := null;
      p_browser_version := null;
      p_os_name         := null;
      p_os_version      := null;
      p_platform_type   := null;
  end parse_user_agent;

  /**
   * Logs session data including browser, OS, and location information
   * Note: Simplified version - detailed logging tables removed
   */
  procedure log_session_data(
    p_session_id in number
    , p_ip_address in varchar2
    , p_user_agent in varchar2
  )
  is
    l_browser_name varchar2(100);
    l_browser_version varchar2(50);
    l_os_name varchar2(100);
    l_os_version varchar2(50);
    l_platform_type varchar2(50);
  begin
    apex_debug.info('==> Logging session data for session ID: %s', p_session_id);

    -- Parse user agent
    parse_user_agent(
      p_user_agent => p_user_agent
      , p_browser_name => l_browser_name
      , p_browser_version => l_browser_version
      , p_os_name => l_os_name
      , p_os_version => l_os_version
      , p_platform_type => l_platform_type
    );

    -- Log parsed data to debug output
    apex_debug.info('==> Browser: %s, OS: %s, Platform: %s',
                   l_browser_name, l_os_name, l_platform_type);
    apex_debug.info('==> Session data logged successfully');

  exception
    when others then
      apex_debug.error('==> Error logging session data: %s', sqlerrm);
  end log_session_data;

  /**
   * Logs user events and activities
   * Note: Simplified version - detailed event tracking tables removed
   */
  procedure log_user_events(
    p_session_id in number
    , p_page in varchar2
    , p_action in varchar2
    , p_details in varchar2 default null
  )
  is
    pragma autonomous_transaction;
  begin
    apex_debug.info('==> Logging user event: %s - %s', p_page, p_action);
    if p_details is not null then
      apex_debug.info('==> Event details: %s', p_details);
    end if;

    commit;

    apex_debug.info('==> User event logged successfully');

  exception
    when others then
      rollback;
      apex_debug.error('==> Error logging user event: %s', sqlerrm);
  end log_user_events;

end lib_log_pkg;
/
