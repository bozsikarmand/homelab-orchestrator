/**
 * Central error code catalog. Every business error raised from a lib_*
 * package goes through here so:
 *
 *   - The catalog of possible failures is one file (greppable, doc'd).
 *   - APEX can register a single error handler that maps -201xx codes to
 *     translated user-friendly messages, instead of every page open-coding
 *     "if SQLCODE = -20104 then ...".
 *   - Renaming / re-numbering happens in one spot.
 *
 * Numbering: ORA-20000 .. ORA-20999 is the user-defined RAISE_APPLICATION_ERROR
 * range. We reserve 100-window blocks per category:
 *
 *   AUTH       -20100 .. -20199
 *   MFA        -20200 .. -20299
 *   RBAC       -20300 .. -20399
 *   TENANT     -20400 .. -20499
 *   CRYPTO     -20500 .. -20599
 *   HIBP       -20600 .. -20699
 *   ALTCHA     -20700 .. -20799
 *   VALIDATION -20800 .. -20899
 *   GENERAL    -20900 .. -20999
 *
 * @author System
 * @created 2026
 */
create or replace package lib_errors_pkg
as

  -- ===== AUTH (lib_authentication_pkg) =====
  c_user_not_found       constant pls_integer := -20101;
  c_account_inactive     constant pls_integer := -20102;
  c_account_locked       constant pls_integer := -20103;
  c_password_invalid     constant pls_integer := -20104;
  c_must_change_password constant pls_integer := -20105;
  c_session_expired      constant pls_integer := -20106;
  c_session_invalid      constant pls_integer := -20107;

  -- ===== MFA (lib_mfa_pkg) =====
  c_mfa_required         constant pls_integer := -20201;
  c_mfa_not_configured   constant pls_integer := -20202;
  c_otp_invalid          constant pls_integer := -20203;
  c_otp_expired          constant pls_integer := -20204;
  c_recovery_code_used   constant pls_integer := -20205;
  c_email_token_invalid  constant pls_integer := -20206;
  c_app_code_invalid     constant pls_integer := -20207;

  -- ===== RBAC (lib_rbac_pkg) =====
  c_permission_denied    constant pls_integer := -20301;
  c_role_not_found       constant pls_integer := -20302;
  c_no_current_user      constant pls_integer := -20303;

  -- ===== TENANT (lib_tenant_pkg) =====
  c_tenant_not_found     constant pls_integer := -20401;
  c_tenant_inactive      constant pls_integer := -20402;
  c_module_not_enabled   constant pls_integer := -20403;

  -- ===== CRYPTO (lib_crypto_pkg) =====
  c_hash_failed          constant pls_integer := -20501;
  c_decrypt_failed       constant pls_integer := -20502;
  c_invalid_key          constant pls_integer := -20503;

  -- ===== HIBP (lib_hibp_pkg) =====
  c_hibp_pwned           constant pls_integer := -20601;
  c_hibp_unreachable     constant pls_integer := -20602;

  -- ===== VALIDATION (generic) =====
  c_required_field       constant pls_integer := -20801;
  c_invalid_format       constant pls_integer := -20802;
  c_value_too_long       constant pls_integer := -20803;
  c_value_too_short      constant pls_integer := -20804;

  -- ===== GENERAL =====
  c_internal_error       constant pls_integer := -20901;
  c_not_implemented      constant pls_integer := -20902;

  /**
   * Raise the given error code with the standard message. Use everywhere
   * instead of inlining `raise_application_error(-20104, '...')`.
   *
   * @param p_code     one of the c_* constants
   * @param p_detail   optional extra context appended to the message
   *                   (e.g. user email, module name) — NEVER include
   *                   secrets like passwords or tokens here.
   */
  procedure raise(
    p_code   in pls_integer,
    p_detail in varchar2 default null
  );

  /**
   * Returns the canonical English message for a code, without raising.
   * Useful for logging / building HTTP responses without throwing.
   */
  function message_for(p_code in pls_integer) return varchar2;

  /**
   * Translation helper for the APEX error filter pattern. Maps an ORA
   * code (positive int) to its user-friendly text; falls back to the
   * generic "internal error" text when the code is unknown.
   *
   * Wire it into your APEX app via Shared Components -> Application
   * Definition -> Error Handling -> Error Handling Function:
   *
   *   return lib_errors_pkg.apex_filter(p_error => p_error);
   */
  function apex_filter(p_error in apex_error.t_error) return apex_error.t_error_result;

end lib_errors_pkg;
/
