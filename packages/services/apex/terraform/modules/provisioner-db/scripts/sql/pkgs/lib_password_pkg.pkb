create or replace package body lib_password_pkg
as
  /**
   * Password Management Package Body
   *
   * @author System
   * @created 2025
   */

  /**
   * Validates password strength
   */
  function validate_password(
    p_password in varchar2
  ) return boolean
  is
    l_length number;
    l_has_uppercase boolean := false;
    l_has_lowercase boolean := false;
    l_has_number boolean := false;
    l_has_special boolean := false;
  begin
    l_length := length(p_password);

    -- Check minimum length
    if l_length < 8 then
      return false;
    end if;

    -- Check for uppercase
    if regexp_like(p_password, '[A-Z]') then
      l_has_uppercase := true;
    end if;

    -- Check for lowercase
    if regexp_like(p_password, '[a-z]') then
      l_has_lowercase := true;
    end if;

    -- Check for numbers
    if regexp_like(p_password, '[0-9]') then
      l_has_number := true;
    end if;

    -- Check for special characters
    if regexp_like(p_password, '[^A-Za-z0-9]') then
      l_has_special := true;
    end if;

    -- Password must have at least 3 of 4 character types
    if (case when l_has_uppercase then 1 else 0 end +
        case when l_has_lowercase then 1 else 0 end +
        case when l_has_number then 1 else 0 end +
        case when l_has_special then 1 else 0 end) < 3 then
      return false;
    end if;

    -- HIBP check is intentionally NOT done here.
    -- Callers (UI) decide whether to surface HIBP as advisory or hard block.
    -- See lib_hibp_pkg.check_password_pwned / get_password_breach_count.

    return true;

  exception
    when others then
      apex_debug.error('==> Error validating password: %s', sqlerrm);
      return false;
  end validate_password;

  /**
   * Gets password validation error message
   */
  function get_password_error(
    p_password in varchar2
  ) return varchar2
  is
  begin
    -- Check minimum length
    if length(p_password) < 8 then
      return 'Password must be at least 8 characters long';
    end if;

    -- Check character complexity
    if not (
      (case when regexp_like(p_password, '[A-Z]') then 1 else 0 end +
       case when regexp_like(p_password, '[a-z]') then 1 else 0 end +
       case when regexp_like(p_password, '[0-9]') then 1 else 0 end +
       case when regexp_like(p_password, '[^A-Za-z0-9]') then 1 else 0 end) >= 3
    ) then
      return 'Password must contain at least 3 of: uppercase, lowercase, number, special character';
    end if;

    -- Check HIBP breach database
    if lib_hibp_pkg.check_password_pwned(p_password) then
      return 'This password has been found in a data breach and cannot be used';
    end if;

    return null;

  exception
    when others then
      return 'Error validating password';
  end get_password_error;

  /**
   * Changes a user's password
   */
  function check_hibp(
    p_password in varchar2
  ) return number
  is
  begin
    if p_password is null then return 0; end if;
    return nvl(lib_hibp_pkg.get_password_breach_count(p_password), 0);
  exception
    when others then
      apex_debug.warn('==> HIBP check failed: %s', sqlerrm);
      return 0;
  end check_hibp;

  function change_password(
    p_user_id in lib_users.id%type
    , p_old_password in varchar2
    , p_new_password in varchar2
    , p_block_on_hibp in boolean default true
  ) return boolean
  is
    l_current_hash varchar2(4000);
    l_old_valid boolean;
  begin
    apex_debug.info('==> Password change request for user ID: %s', p_user_id);

    -- Validate new password (technical requirements only — HIBP separate)
    if not validate_password(p_new_password) then
      apex_debug.warn('==> New password does not meet requirements');
      return false;
    end if;

    -- HIBP check — block if requested
    if p_block_on_hibp and check_hibp(p_new_password) > 0 then
      apex_debug.warn('==> Password found in HIBP — blocked by p_block_on_hibp=TRUE');
      return false;
    end if;

    -- Verify old password
    select password into l_current_hash
    from lib_users
    where id = p_user_id;

    l_old_valid := lib_crypto_pkg.verify(p_old_password, l_current_hash);

    if not l_old_valid then
      apex_debug.warn('==> Old password verification failed');
      return false;
    end if;

    -- Update password
    return lib_authentication_pkg.update_hash(p_user_id, p_new_password);

  exception
    when others then
      apex_debug.error('==> Error changing password: %s', sqlerrm);
      return false;
  end change_password;

  /**
   * Initiates forgotten password process
   */
  function forgotten_password(
    p_email in lib_users.email_address%type
  ) return varchar2
  is
    l_user_id number;
    l_token varchar2(100);
  begin
    apex_debug.info('==> Forgotten password request for: %s', p_email);

    -- Get user ID
    select id into l_user_id
    from lib_users
    where email_address = lower(p_email)
    and is_user_active = true;

    -- Generate reset token (15 minute expiry)
    l_token := lib_mfa_pkg.generate_token(
      p_user_id => l_user_id
      , p_token_type => 'PASSWORD_RESET'
      , p_expiry_minutes => 15
    );

    apex_debug.info('==> Reset token generated');

    return l_token;

  exception
    when no_data_found then
      apex_debug.warn('==> User not found or inactive: %s', p_email);
      return null;
    when others then
      apex_debug.error('==> Error in forgotten_password: %s', sqlerrm);
      return null;
  end forgotten_password;

  /**
   * Resets password using token
   */
  function reset_password_with_token(
    p_token in varchar2
    , p_new_password in varchar2
  ) return boolean
  is
    l_user_id number;
    l_token_valid boolean;
  begin
    apex_debug.info('==> Password reset with token');

    -- Validate new password
    if not validate_password(p_new_password) then
      apex_debug.warn('==> New password does not meet requirements');
      return false;
    end if;

    -- Validate token and get user ID
    l_user_id := lib_mfa_pkg.get_user_from_token(p_token, 'PASSWORD_RESET');

    if l_user_id is null then
      apex_debug.warn('==> Invalid or expired token');
      return false;
    end if;

    -- Update password
    if lib_authentication_pkg.update_hash(l_user_id, p_new_password) then
      -- Invalidate the token
      lib_mfa_pkg.invalidate_token(p_token);
      apex_debug.info('==> Password reset successfully');
      return true;
    end if;

    return false;

  exception
    when others then
      apex_debug.error('==> Error resetting password: %s', sqlerrm);
      return false;
  end reset_password_with_token;

  procedure apex_change_my_password(
    p_current_password in varchar2
  , p_new_password     in varchar2
  , p_confirm_password in varchar2
  )
  is
    l_user_id lib_users.id%type := to_number(V('G_USER_ID'));
    l_ok      boolean;
  begin
    if l_user_id is null then
      lib_errors_pkg.raise(p_code => lib_errors_pkg.c_no_current_user);
    end if;

    -- Server-side belt-and-braces: page-level Dynamic Action / validation
    -- can be bypassed (JS off, direct API call). Always re-check here.
    if p_new_password is null or p_confirm_password is null then
      lib_errors_pkg.raise(p_code => lib_errors_pkg.c_required_field);
    end if;

    if p_new_password <> p_confirm_password then
      lib_errors_pkg.raise(p_code => lib_errors_pkg.c_password_invalid);
    end if;

    l_ok := change_password(
      p_user_id       => l_user_id
    , p_old_password  => p_current_password
    , p_new_password  => p_new_password
    , p_block_on_hibp => true
    );

    if not l_ok then
      -- change_password swallows internal errors and returns false; surface
      -- a generic password error to the user. The detailed diagnostic is in
      -- apex_debug already (logged inside change_password itself).
      lib_errors_pkg.raise(p_code => lib_errors_pkg.c_password_invalid);
    end if;

    apex_application.g_print_success_message := apex_lang.message('LIB_PASSWORD_CHANGED');
  exception
    when others then
      apex_debug.error('==> lib_password_pkg.apex_change_my_password error: %s', sqlerrm);
      raise;
  end apex_change_my_password;

end lib_password_pkg;
/
