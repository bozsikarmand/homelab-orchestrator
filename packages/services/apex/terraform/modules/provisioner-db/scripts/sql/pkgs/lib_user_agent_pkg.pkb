create or replace package body lib_user_agent_pkg
as
  /**
   * Body for lib_user_agent_pkg — bridges PL/SQL into the YAUAA-based
   * Java class `lib_user_agent_parser`.
   *
   * @author System
   * @created 2026
   */

  -- =====================================================================
  -- Java bridge functions (private)
  -- =====================================================================

  function jbridge_parse(p_user_agent in varchar2) return varchar2
  as language java name 'lib_user_agent_parser.parse(java.lang.String) return java.lang.String';

  function jbridge_parse_with_hints(
    p_user_agent              in varchar2,
    p_sec_ch_ua               in varchar2,
    p_sec_ch_ua_platform      in varchar2,
    p_sec_ch_ua_platform_ver  in varchar2,
    p_sec_ch_ua_mobile        in varchar2,
    p_sec_ch_ua_full_ver_list in varchar2,
    p_sec_ch_ua_model         in varchar2
  ) return varchar2
  as language java name 'lib_user_agent_parser.parseWithHints(java.lang.String, java.lang.String, java.lang.String, java.lang.String, java.lang.String, java.lang.String, java.lang.String) return java.lang.String';

  -- =====================================================================
  -- Helpers
  -- =====================================================================

  /**
   * Split a "A|B|C|D|E|F" string into a t_parsed record.
   * Empty / "UNKNOWN" / "USER_AGENT_IS_UNKNOWN" yield NULL fields.
   */
  function split_pipes(p_raw in varchar2) return t_parsed
  is
    l_out t_parsed;
  begin
    if p_raw is null or p_raw = 'USER_AGENT_IS_UNKNOWN' then
      return l_out;
    end if;

    l_out.browser_name    := nullif(regexp_substr(p_raw, '[^|]+', 1, 1), 'UNKNOWN');
    l_out.browser_version := nullif(regexp_substr(p_raw, '[^|]+', 1, 2), 'UNKNOWN');
    l_out.os_name         := nullif(regexp_substr(p_raw, '[^|]+', 1, 3), 'UNKNOWN');
    l_out.os_version      := nullif(regexp_substr(p_raw, '[^|]+', 1, 4), 'UNKNOWN');
    l_out.device_class    := nullif(regexp_substr(p_raw, '[^|]+', 1, 5), 'UNKNOWN');
    l_out.agent_class     := nullif(regexp_substr(p_raw, '[^|]+', 1, 6), 'UNKNOWN');
    return l_out;
  end split_pipes;

  -- =====================================================================
  -- Public API
  -- =====================================================================

  function parse_raw(p_user_agent in varchar2) return varchar2
  is
  begin
    return jbridge_parse(p_user_agent);
  end parse_raw;

  function parse(p_user_agent in varchar2) return t_parsed
  is
  begin
    return split_pipes(jbridge_parse(p_user_agent));
  exception
    when others then
      apex_debug.warn('==> lib_user_agent_pkg.parse failed: %s', sqlerrm);
      return split_pipes(null);
  end parse;

  function parse_with_hints(
    p_user_agent              in varchar2,
    p_sec_ch_ua               in varchar2 default null,
    p_sec_ch_ua_platform      in varchar2 default null,
    p_sec_ch_ua_platform_ver  in varchar2 default null,
    p_sec_ch_ua_mobile        in varchar2 default null,
    p_sec_ch_ua_full_ver_list in varchar2 default null,
    p_sec_ch_ua_model         in varchar2 default null
  ) return t_parsed
  is
  begin
    return split_pipes(jbridge_parse_with_hints(
      p_user_agent,
      p_sec_ch_ua,
      p_sec_ch_ua_platform,
      p_sec_ch_ua_platform_ver,
      p_sec_ch_ua_mobile,
      p_sec_ch_ua_full_ver_list,
      p_sec_ch_ua_model));
  exception
    when others then
      apex_debug.warn('==> lib_user_agent_pkg.parse_with_hints failed: %s', sqlerrm);
      return split_pipes(null);
  end parse_with_hints;

  /**
   * Read User-Agent + Sec-CH-UA-* from the current request via OWA_UTIL.
   * APEX exposes HTTP headers as CGI env vars: dashes become underscores
   * and the HTTP_ prefix is added (Sec-CH-UA → HTTP_SEC_CH_UA).
   */
  function parse_current_request return t_parsed
  is
    l_ua    varchar2(4000);
    l_ch_ua varchar2(4000);
    l_ch_pf varchar2(200);
    l_ch_pv varchar2(200);
    l_ch_mb varchar2(20);
    l_ch_fv varchar2(4000);
    l_ch_md varchar2(200);
  begin
    -- owa_util.get_cgi_env returns NULL for missing headers (no exception).
    l_ua    := owa_util.get_cgi_env('HTTP_USER_AGENT');
    l_ch_ua := owa_util.get_cgi_env('HTTP_SEC_CH_UA');
    l_ch_pf := owa_util.get_cgi_env('HTTP_SEC_CH_UA_PLATFORM');
    l_ch_pv := owa_util.get_cgi_env('HTTP_SEC_CH_UA_PLATFORM_VERSION');
    l_ch_mb := owa_util.get_cgi_env('HTTP_SEC_CH_UA_MOBILE');
    l_ch_fv := owa_util.get_cgi_env('HTTP_SEC_CH_UA_FULL_VERSION_LIST');
    l_ch_md := owa_util.get_cgi_env('HTTP_SEC_CH_UA_MODEL');

    return parse_with_hints(
      p_user_agent              => l_ua,
      p_sec_ch_ua               => l_ch_ua,
      p_sec_ch_ua_platform      => l_ch_pf,
      p_sec_ch_ua_platform_ver  => l_ch_pv,
      p_sec_ch_ua_mobile        => l_ch_mb,
      p_sec_ch_ua_full_ver_list => l_ch_fv,
      p_sec_ch_ua_model         => l_ch_md);
  end parse_current_request;

end lib_user_agent_pkg;
/
