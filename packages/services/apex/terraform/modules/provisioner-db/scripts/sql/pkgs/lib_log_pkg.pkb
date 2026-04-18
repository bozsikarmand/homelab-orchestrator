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
   * Parses user agent string to extract browser and OS information
   * Private helper function
   */
  procedure parse_user_agent(
    p_user_agent in varchar2
    , p_browser_name out varchar2
    , p_browser_version out varchar2
    , p_os_name out varchar2
    , p_os_version out varchar2
    , p_platform_type out varchar2
  )
  is
  begin
    -- Simplified user agent parsing
    -- In production, use a proper user agent parser library

    -- Detect browser
    if p_user_agent like '%Chrome%' then
      p_browser_name := 'Chrome';
    elsif p_user_agent like '%Firefox%' then
      p_browser_name := 'Firefox';
    elsif p_user_agent like '%Safari%' and p_user_agent not like '%Chrome%' then
      p_browser_name := 'Safari';
    elsif p_user_agent like '%Edge%' then
      p_browser_name := 'Edge';
    else
      p_browser_name := 'Unknown';
    end if;

    -- Detect OS
    if p_user_agent like '%Windows%' then
      p_os_name := 'Windows';
    elsif p_user_agent like '%Mac OS%' then
      p_os_name := 'macOS';
    elsif p_user_agent like '%Linux%' then
      p_os_name := 'Linux';
    elsif p_user_agent like '%Android%' then
      p_os_name := 'Android';
    elsif p_user_agent like '%iOS%' or p_user_agent like '%iPhone%' or p_user_agent like '%iPad%' then
      p_os_name := 'iOS';
    else
      p_os_name := 'Unknown';
    end if;

    -- Detect platform type
    if p_user_agent like '%Mobile%' or p_user_agent like '%Android%' or p_user_agent like '%iPhone%' then
      p_platform_type := 'Mobile';
    elsif p_user_agent like '%Tablet%' or p_user_agent like '%iPad%' then
      p_platform_type := 'Tablet';
    else
      p_platform_type := 'Desktop';
    end if;

    -- Set default versions
    p_browser_version := null;
    p_os_version := null;

  exception
    when others then
      apex_debug.error('==> Error parsing user agent: %s', sqlerrm);
      p_browser_name := 'Unknown';
      p_browser_version := null;
      p_os_name := 'Unknown';
      p_os_version := null;
      p_platform_type := 'Unknown';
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
