create or replace package body lib_event_pkg
as
  /**
   * Body — see spec for design notes.
   */

  /* Read an APEX/ORDS context value defensively. owa_util raises outside
     a HTTP context (e.g. background jobs); also can hand back chr(0)
     padding which we trim out. */
  function safe_cgi(p_name in varchar2) return varchar2 is
    l varchar2(4000);
  begin
    l := owa_util.get_cgi_env(p_name);
    if l is null then return null; end if;
    return rtrim(l, chr(0) || ' ');
  exception when others then
    return null;
  end safe_cgi;

  function safe_apex_session return number is
  begin
    return v('APP_SESSION');
  exception when others then
    return null;
  end safe_apex_session;

  procedure log_event(
    p_category   in varchar2,
    p_action     in varchar2,
    p_severity   in varchar2 default 'INFO',
    p_user_id    in number   default null,
    p_payload    in clob     default null,
    p_session_id in number   default null,
    p_ip         in varchar2 default null,
    p_user_agent in varchar2 default null
  )
  is
    pragma autonomous_transaction;
    l_sid number;
    l_ip  varchar2(45);
    l_ua  varchar2(500);
  begin
    l_sid := nvl(p_session_id, safe_apex_session);
    l_ip  := substr(nvl(p_ip,         safe_cgi('REMOTE_ADDR')),       1, 45);
    l_ua  := substr(nvl(p_user_agent, safe_cgi('HTTP_USER_AGENT')),   1, 500);

    insert into lib_events
      (category, action, severity, user_id, apex_session_id, ip_address, user_agent, payload)
    values
      (p_category, p_action, nvl(p_severity, 'INFO'), p_user_id, l_sid, l_ip, l_ua, p_payload);

    commit;
  exception
    when others then
      -- Logging must never break business code. Roll back the autonomous
      -- transaction and swallow.
      rollback;
      apex_debug.warn('lib_event_pkg.log_event failed: %s', sqlerrm);
  end log_event;

  procedure log_info(
    p_category in varchar2, p_action in varchar2,
    p_user_id  in number default null, p_payload in clob default null
  ) is
  begin
    log_event(p_category, p_action, 'INFO', p_user_id, p_payload);
  end log_info;

  procedure log_warn(
    p_category in varchar2, p_action in varchar2,
    p_user_id  in number default null, p_payload in clob default null
  ) is
  begin
    log_event(p_category, p_action, 'WARN', p_user_id, p_payload);
  end log_warn;

  procedure log_error(
    p_category in varchar2, p_action in varchar2,
    p_user_id  in number default null, p_payload in clob default null
  ) is
  begin
    log_event(p_category, p_action, 'ERROR', p_user_id, p_payload);
  end log_error;

  function kv(
    p_k1 in varchar2 default null, p_v1 in varchar2 default null,
    p_k2 in varchar2 default null, p_v2 in varchar2 default null,
    p_k3 in varchar2 default null, p_v3 in varchar2 default null,
    p_k4 in varchar2 default null, p_v4 in varchar2 default null,
    p_k5 in varchar2 default null, p_v5 in varchar2 default null,
    p_k6 in varchar2 default null, p_v6 in varchar2 default null
  ) return clob
  is
    l_clob clob;
  begin
    apex_json.initialize_clob_output;
    apex_json.open_object;
    if p_k1 is not null and p_v1 is not null then apex_json.write(p_k1, p_v1); end if;
    if p_k2 is not null and p_v2 is not null then apex_json.write(p_k2, p_v2); end if;
    if p_k3 is not null and p_v3 is not null then apex_json.write(p_k3, p_v3); end if;
    if p_k4 is not null and p_v4 is not null then apex_json.write(p_k4, p_v4); end if;
    if p_k5 is not null and p_v5 is not null then apex_json.write(p_k5, p_v5); end if;
    if p_k6 is not null and p_v6 is not null then apex_json.write(p_k6, p_v6); end if;
    apex_json.close_object;
    l_clob := apex_json.get_clob_output;
    apex_json.free_output;
    return l_clob;
  exception when others then
    return null;
  end kv;

  procedure purge_old(p_keep_days in number default 90)
  is
    pragma autonomous_transaction;
  begin
    delete from lib_events
    where event_at < systimestamp - numtodsinterval(greatest(p_keep_days, 1), 'day');
    commit;
  end purge_old;

end lib_event_pkg;
/
