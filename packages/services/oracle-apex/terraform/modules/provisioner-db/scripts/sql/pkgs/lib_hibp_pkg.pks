/**
 * HIBP (Have I Been Pwned) Integration Package
 * Checks passwords against the HIBP Pwned Passwords API using k-anonymity
 *
 * Only the first 5 characters of the SHA-1 hash are sent to the API,
 * so the full password hash never leaves the server.
 *
 * References:
 * - https://haveibeenpwned.com/API/v3#PwnedPasswords
 * - Uses APEX_WEB_SERVICE for HTTP calls
 * - Uses DBMS_CRYPTO for SHA-1 hashing
 *
 * @author System
 * @created 2025
 */
create or replace package lib_hibp_pkg
as

  /**
   * Checks if a password has been found in known data breaches
   * Uses the HIBP Pwned Passwords API with k-anonymity model
   *
   * @example
   * if lib_hibp_pkg.check_password_pwned(p_password => 'password123') then
   *   dbms_output.put_line('Password is compromised!');
   * end if;
   *
   * @param p_password varchar2 Plain text password to check
   * @return boolean TRUE if password is compromised, FALSE if clean or API unavailable
   */
  function check_password_pwned(
    p_password in varchar2
  ) return boolean;

  /**
   * Gets the number of times a password appears in known data breaches
   * Uses the HIBP Pwned Passwords API with k-anonymity model
   *
   * @example
   * declare
   *   l_count number;
   * begin
   *   l_count := lib_hibp_pkg.get_password_breach_count(p_password => 'password123');
   *   if l_count > 0 then
   *     dbms_output.put_line('Found ' || l_count || ' times in breaches');
   *   end if;
   * end;
   *
   * @param p_password varchar2 Plain text password to check
   * @return number Number of times found in breaches (0 if clean or API unavailable)
   */
  function get_password_breach_count(
    p_password in varchar2
  ) return number;

end lib_hibp_pkg;
/
