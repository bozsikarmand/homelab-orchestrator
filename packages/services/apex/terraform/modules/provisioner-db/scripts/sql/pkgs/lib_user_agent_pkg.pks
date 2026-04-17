/**
 * User-Agent + Sec-CH-UA-* Client Hints parser.
 * Thin PL/SQL wrapper over the YAUAA-backed Java class lib_user_agent_parser.
 *
 * The Java side returns a pipe-separated string:
 *   AgentName | AgentVersion | OperatingSystemName | OperatingSystemVersion
 *   | DeviceClass | AgentClass
 *
 * Use the record-typed entry points below to avoid having to split it
 * yourself; pass in whatever Sec-CH-UA-* headers you have, the rest stay null.
 *
 * @author System
 * @created 2026
 */
create or replace package lib_user_agent_pkg
as
  type t_parsed is record (
    browser_name      varchar2(100),
    browser_version   varchar2(50),
    os_name           varchar2(100),
    os_version        varchar2(50),
    device_class      varchar2(50),  -- Desktop / Phone / Tablet / Robot / ...
    agent_class       varchar2(50)   -- Browser / Robot / Hacker / Mobile App
  );

  /**
   * Parse a raw User-Agent string only (no Client Hints available).
   */
  function parse(p_user_agent in varchar2) return t_parsed;

  /**
   * Parse with Client Hints. Pass NULL for any header you don't have.
   * Modern Chromium (UA reduction era) needs at least Sec-CH-UA + Platform
   * to be detected reliably; without them you'll get "Chromium 124" instead
   * of "Google Chrome 124".
   */
  function parse_with_hints(
    p_user_agent              in varchar2,
    p_sec_ch_ua               in varchar2 default null,
    p_sec_ch_ua_platform      in varchar2 default null,
    p_sec_ch_ua_platform_ver  in varchar2 default null,
    p_sec_ch_ua_mobile        in varchar2 default null,
    p_sec_ch_ua_full_ver_list in varchar2 default null,
    p_sec_ch_ua_model         in varchar2 default null
  ) return t_parsed;

  /**
   * Convenience: read the CGI/HTTP request headers (User-Agent + Sec-CH-UA-*)
   * from the current APEX session via OWA_UTIL.GET_CGI_ENV and parse them.
   * Useful from page processes, post-auth hooks, session loggers, etc.
   */
  function parse_current_request return t_parsed;

  /**
   * Pipe-separated raw output (legacy callers that prefer to split themselves).
   */
  function parse_raw(p_user_agent in varchar2) return varchar2;

end lib_user_agent_pkg;
/
