/**
 * Password Management Package
 * Provides password change, reset, and validation functions
 *
 * @author System
 * @created 2025
 */
create or replace package lib_password_pkg
as

  /**
   * Changes a user's password
   * Validates old password and updates to new password
   *
   * @example
   * if lib_password_pkg.change_password(
   *   p_user_id => 123
   *   , p_old_password => 'oldpass'
   *   , p_new_password => 'newpass'
   * ) then
   *   dbms_output.put_line('Password changed successfully');
   * end if;
   *
   * @param p_user_id number User ID
   * @param p_old_password varchar2 Current password
   * @param p_new_password varchar2 New password
   * @return boolean TRUE if successful, FALSE otherwise
   */
  function change_password(
    p_user_id in lib_users.id%type
    , p_old_password in varchar2
    , p_new_password in varchar2
    , p_block_on_hibp in boolean default true
  ) return boolean;

  /**
   * Returns the HIBP breach count for a password (0 if clean or API unreachable).
   * Centralized HIBP wrapper for UI advisory checks (e.g. password change form).
   */
  function check_hibp(
    p_password in varchar2
  ) return number;

  /**
   * Initiates forgotten password process
   * Generates a reset token and returns it
   *
   * @example
   * declare
   *   l_token varchar2(100);
   * begin
   *   l_token := lib_password_pkg.forgotten_password(
   *     p_email => 'user@example.com'
   *   );
   * end;
   *
   * @param p_email varchar2 User's email address
   * @return varchar2 Reset token to be sent to user
   */
  function forgotten_password(
    p_email in lib_users.email_address%type
  ) return varchar2;

  /**
   * Resets password using token
   * Validates token and sets new password
   *
   * @example
   * if lib_password_pkg.reset_password_with_token(
   *   p_token => 'reset_token_here'
   *   , p_new_password => 'newpass'
   * ) then
   *   dbms_output.put_line('Password reset successfully');
   * end if;
   *
   * @param p_token varchar2 Reset token
   * @param p_new_password varchar2 New password
   * @return boolean TRUE if successful, FALSE otherwise
   */
  function reset_password_with_token(
    p_token in varchar2
    , p_new_password in varchar2
  ) return boolean;

  /**
   * Validates password strength
   * Checks password against policy requirements
   *
   * @example
   * if lib_password_pkg.validate_password(
   *   p_password => 'Test123!'
   * ) then
   *   dbms_output.put_line('Password is valid');
   * end if;
   *
   * @param p_password varchar2 Password to validate
   * @return boolean TRUE if valid, FALSE otherwise
   */
  function validate_password(
    p_password in varchar2
  ) return boolean;

  /**
   * Gets password validation error message
   *
   * @param p_password varchar2 Password to validate
   * @return varchar2 Error message or NULL if valid
   */
  function get_password_error(
    p_password in varchar2
  ) return varchar2;

  /**
   * APEX-aware wrapper: changes the current authenticated user's password.
   * Decoupled from page-item naming — values are passed in directly so
   * the same procedure can serve any page regardless of item name choice.
   *
   * In APEX Page Designer use the "Invoke API" process and map the three
   * parameters to your actual page items via the Parameters panel.
   *
   * The wrapper:
   *   - Reads the user from V('G_USER_ID')
   *   - Validates that p_new == p_confirm and neither is null
   *     (server-side belt-and-braces — page validation can be bypassed
   *     by JS being off or the API being called from elsewhere)
   *   - Calls lib_password_pkg.change_password (verifies the old
   *     password, validates the new one, runs HIBP, updates the hash)
   *   - Sets apex_application.g_print_success_message to LIB_PASSWORD_CHANGED
   *   - On failure raises via lib_errors_pkg (apex_filter renders the
   *     localized message inline)
   *
   * Sensitive item clearing is the page's responsibility — APEX 24.2
   * already auto-clears Password-type items after submit; if the page
   * uses Text items for some reason, add a Process(es) on the page.
   *
   * @param p_current_password varchar2 Current password (verified against
   *                                    stored hash inside change_password)
   * @param p_new_password     varchar2 New plain-text password
   * @param p_confirm_password varchar2 Confirmation of the new password
   *
   * @example
   * -- In Page Designer:
   * --   Processing -> Process -> Type: Invoke API
   * --   Package: LIB_PASSWORD_PKG
   * --   Procedure: APEX_CHANGE_MY_PASSWORD
   * --   Parameters:
   * --     p_current_password -> &P104_CURRENT_PASSWORD.
   * --     p_new_password     -> &P104_NEW_PASSWORD.
   * --     p_confirm_password -> &P104_CONFIRM_NEW_PASSWORD.
   */
  procedure apex_change_my_password(
    p_current_password in varchar2
  , p_new_password     in varchar2
  , p_confirm_password in varchar2
  );

end lib_password_pkg;
/
