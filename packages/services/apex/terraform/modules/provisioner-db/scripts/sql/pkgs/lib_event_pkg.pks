/**
 * Central app-event audit logger.
 *
 * Replaces ad-hoc apex_debug.* calls (which evaporate in production) with
 * a single LIB.lib_events insert per event. Use the lib_events_today_v /
 * lib_recent_errors_v / lib_auth_events_v views to answer operational
 * questions ("how many failed logins today?") with one SELECT.
 *
 * All log_* procedures use AUTONOMOUS_TRANSACTION so a business txn
 * rollback does NOT erase the audit trail (you still see the failed
 * attempt that triggered the rollback).
 *
 * Design decisions:
 *   - String-typed category/action so adding new event kinds doesn't need
 *     a schema/code change. Document the canonical values below for grep-ability.
 *   - APEX context (session, IP, UA) auto-filled from V('APP_SESSION') +
 *     OWA_UTIL when available, NULL outside an APEX request.
 *   - Payload as JSON CLOB to attach arbitrary context without schema churn.
 *
 * Canonical category / action vocabulary (extend as needed):
 *
 *   AUTH         LOGIN_SUCCESS, LOGIN_FAIL_PASSWORD, LOGIN_FAIL_USER,
 *                LOGIN_LOCKED, LOGOUT, PASSWORD_CHANGED, PASSWORD_RESET
 *   MFA          MFA_VERIFIED, OTP_INVALID, RECOVERY_USED, MFA_ENABLED,
 *                MFA_DISABLED, EMAIL_TOKEN_SENT, EMAIL_TOKEN_VERIFIED
 *   TENANT       TENANT_CREATED, TENANT_USER_ASSIGNED, TENANT_MODULE_ENABLED
 *   SCRAPER      SCRAPER_RUN_STARTED, SCRAPER_RUN_COMPLETED, SCRAPER_RUN_FAILED
 *   SECURITY     IP_BLOCKED, RATE_LIMITED, SUSPICIOUS_ACTIVITY
 *   GENERAL      anything that doesn't fit elsewhere
 *
 * @author System
 * @created 2026
 */
create or replace package lib_event_pkg
as

  /**
   * Generic logger. All other log_* procs delegate here.
   *
   * @param p_category    high-level grouping (AUTH/MFA/TENANT/SCRAPER/...)
   * @param p_action      specific event verb (LOGIN_SUCCESS, OTP_INVALID, ...)
   * @param p_severity    INFO (default) / WARN / ERROR
   * @param p_user_id     lib_users.id if known, NULL for pre-auth events
   * @param p_payload     JSON string for extra context (NULL skipped)
   * @param p_session_id  override APEX session id (otherwise V('APP_SESSION'))
   * @param p_ip          override IP (otherwise OWA_UTIL.GET_CGI_ENV('REMOTE_ADDR'))
   * @param p_user_agent  override UA (otherwise OWA_UTIL.GET_CGI_ENV('HTTP_USER_AGENT'))
   */
  procedure log_event(
    p_category   in varchar2,
    p_action     in varchar2,
    p_severity   in varchar2 default 'INFO',
    p_user_id    in number   default null,
    p_payload    in clob     default null,
    p_session_id in number   default null,
    p_ip         in varchar2 default null,
    p_user_agent in varchar2 default null
  );

  -- Convenience wrappers — same as log_event but with severity baked in.
  procedure log_info(
    p_category in varchar2,
    p_action   in varchar2,
    p_user_id  in number   default null,
    p_payload  in clob     default null
  );

  procedure log_warn(
    p_category in varchar2,
    p_action   in varchar2,
    p_user_id  in number   default null,
    p_payload  in clob     default null
  );

  procedure log_error(
    p_category in varchar2,
    p_action   in varchar2,
    p_user_id  in number   default null,
    p_payload  in clob     default null
  );

  /**
   * Build a small JSON payload from key/value pairs without typing apex_json
   * incantations everywhere. NULLs are skipped. Use:
   *   lib_event_pkg.log_warn('AUTH','LOGIN_FAIL_PASSWORD',
   *     p_user_id => l_uid,
   *     p_payload => lib_event_pkg.kv('attempt', l_attempt, 'remaining', l_left));
   *
   * Variadic-ish: accepts up to 6 key/value pairs. For richer payloads,
   * build the JSON yourself with apex_json.
   */
  function kv(
    p_k1 in varchar2 default null, p_v1 in varchar2 default null,
    p_k2 in varchar2 default null, p_v2 in varchar2 default null,
    p_k3 in varchar2 default null, p_v3 in varchar2 default null,
    p_k4 in varchar2 default null, p_v4 in varchar2 default null,
    p_k5 in varchar2 default null, p_v5 in varchar2 default null,
    p_k6 in varchar2 default null, p_v6 in varchar2 default null
  ) return clob;

  /**
   * One-time housekeeping: prune events older than p_keep_days. Schedule
   * via DBMS_SCHEDULER weekly. Default keep window: 90 days (long enough
   * for compliance / forensics, short enough to keep the table fast).
   */
  procedure purge_old(p_keep_days in number default 90);

end lib_event_pkg;
/
