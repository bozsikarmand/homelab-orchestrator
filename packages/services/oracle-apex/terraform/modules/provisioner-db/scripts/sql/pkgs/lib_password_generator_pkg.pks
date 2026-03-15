/**
 * Password Generator Package
 * Generates secure random passwords
 *
 * @author System
 * @created 2025
 */
create or replace package lib_password_generator_pkg
as

  /**
   * Generates a secure random password
   *
   * @example
   * declare
   *   l_password varchar2(100);
   * begin
   *   l_password := lib_password_generator_pkg.generate(
   *     p_length => 16
   *     , p_include_uppercase => true
   *     , p_include_lowercase => true
   *     , p_include_numbers => true
   *     , p_include_special => true
   *   );
   * end;
   *
   * @param p_length number Length of password (default 16)
   * @param p_include_uppercase boolean Include uppercase letters
   * @param p_include_lowercase boolean Include lowercase letters
   * @param p_include_numbers boolean Include numbers
   * @param p_include_special boolean Include special characters
   * @return varchar2 Generated password
   */
  function generate(
    p_length in number default 16
    , p_include_uppercase in boolean default true
    , p_include_lowercase in boolean default true
    , p_include_numbers in boolean default true
    , p_include_special in boolean default true
  ) return varchar2;

end lib_password_generator_pkg;
/
