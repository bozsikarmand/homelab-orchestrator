create or replace package body lib_errors_pkg
as
  /**
   * Body — see spec for design.
   */

  -- Map every code to its canonical English text. Keep in sync with the
  -- spec constants. Translations stay in APEX text messages
  -- (NXS_ERR_* keys, see 05_text_messages.sql) so the UI can localize.
  function message_for(p_code in pls_integer) return varchar2 is
  begin
    return case p_code
      -- AUTH
      when c_user_not_found       then 'User not found'
      when c_account_inactive     then 'Account is inactive'
      when c_account_locked       then 'Account is locked — too many failed attempts'
      when c_password_invalid     then 'Invalid credentials'
      when c_must_change_password then 'Password change required'
      when c_session_expired      then 'Session expired'
      when c_session_invalid      then 'Session invalid'
      -- MFA
      when c_mfa_required         then 'Multi-factor authentication required'
      when c_mfa_not_configured   then 'Multi-factor authentication not configured for this user'
      when c_otp_invalid          then 'Invalid verification code'
      when c_otp_expired          then 'Verification code expired'
      when c_recovery_code_used   then 'Recovery code already used'
      when c_email_token_invalid  then 'Email verification token invalid or expired'
      when c_app_code_invalid     then 'Application code invalid'
      -- RBAC
      when c_permission_denied    then 'You do not have permission to perform this action'
      when c_role_not_found       then 'Role not found'
      when c_no_current_user      then 'No authenticated user in session'
      -- TENANT
      when c_tenant_not_found     then 'Tenant not found'
      when c_tenant_inactive      then 'Tenant is inactive'
      when c_module_not_enabled   then 'Module not enabled for this tenant'
      -- CRYPTO
      when c_hash_failed          then 'Password hashing failed'
      when c_decrypt_failed       then 'Decryption failed — invalid key or tampered data'
      when c_invalid_key          then 'Invalid encryption key'
      -- HIBP
      when c_hibp_pwned           then 'This password has appeared in a known data breach'
      when c_hibp_unreachable     then 'Password breach check service is unreachable'
      -- Validation
      when c_required_field       then 'Required field is missing'
      when c_invalid_format       then 'Value has an invalid format'
      when c_value_too_long       then 'Value is too long'
      when c_value_too_short      then 'Value is too short'
      -- General
      when c_internal_error       then 'An internal error occurred'
      when c_not_implemented      then 'This feature is not yet implemented'
      else                             'Unknown error (' || p_code || ')'
    end;
  end message_for;

  procedure raise(
    p_code   in pls_integer,
    p_detail in varchar2 default null
  )
  is
    l_msg varchar2(2000);
  begin
    l_msg := message_for(p_code);
    if p_detail is not null then
      l_msg := l_msg || ' — ' || p_detail;
    end if;
    raise_application_error(p_code, l_msg);
  end raise;

  function apex_filter(p_error in apex_error.t_error) return apex_error.t_error_result is
    l_result   apex_error.t_error_result;
    l_ora_code pls_integer;
  begin
    l_result := apex_error.init_error_result(p_error => p_error);

    -- Only intercept the -201xx..-209xx user-defined range; let APEX
    -- handle the rest (ORA-xxx system errors, validation failures it
    -- already knows how to render, etc.).
    l_ora_code := p_error.ora_sqlcode;

    if l_ora_code BETWEEN -20999 AND -20100 THEN
      l_result.message := message_for(l_ora_code);
      -- Drop the noisy ORA-2010x stack from the user-visible message;
      -- keep it in the additional_info for developers + apex_debug.
      l_result.additional_info := p_error.ora_sqlerrm;
      -- Don't show the SQL text or call stack to end users.
      l_result.display_location := apex_error.c_inline_in_notification;
    end if;

    return l_result;
  end apex_filter;

end lib_errors_pkg;
/
