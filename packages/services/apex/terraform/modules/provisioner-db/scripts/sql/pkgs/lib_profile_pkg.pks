/**
 * User Profile Package
 * Read and update user profile fields (name, email) on lib_users.
 * Email change requires a separate verification flow and is not
 * handled here.
 *
 * @author Armand Bozsik
 * @created 2026
 */
create or replace package lib_profile_pkg
as

  /**
   * Load profile data for a user.
   *
   * @param p_user_id number User ID
   * @param p_first_name out varchar2
   * @param p_middle_name out varchar2
   * @param p_last_name out varchar2
   * @param p_email out varchar2
   */
  procedure get_profile(
    p_user_id      in  lib_users.id%type
    , p_first_name  out lib_users.first_name%type
    , p_middle_name out lib_users.middle_name%type
    , p_last_name   out lib_users.last_name%type
    , p_email       out lib_users.email_address%type
  );

  /**
   * Update the name fields on a user's profile. Email change is NOT
   * handled here — use a separate verification flow.
   *
   * @param p_user_id number User ID
   * @param p_first_name varchar2
   * @param p_middle_name varchar2 optional
   * @param p_last_name varchar2
   */
  procedure update_profile(
    p_user_id     in lib_users.id%type
    , p_first_name  in lib_users.first_name%type
    , p_middle_name in lib_users.middle_name%type default null
    , p_last_name   in lib_users.last_name%type
  );

end lib_profile_pkg;
/
