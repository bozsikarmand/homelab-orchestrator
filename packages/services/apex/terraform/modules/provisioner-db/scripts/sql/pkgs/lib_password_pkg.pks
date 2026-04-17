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

end lib_password_pkg;
/
