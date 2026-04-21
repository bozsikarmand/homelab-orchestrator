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

  /**
   * APEX-aware loader: fills the standard "My Data"-style page items
   * with the current authenticated user's profile (read from
   * V('G_USER_ID')). Items are addressed by naming convention:
   *
   *   {prefix}ID, {prefix}EMAIL_ADDRESS, {prefix}DISPLAY_EMAIL_ADDRESS,
   *   {prefix}FIRST_NAME, {prefix}MIDDLE_NAME, {prefix}LAST_NAME,
   *   {prefix}LOCALE
   *
   * @param p_item_prefix varchar2 Page-item prefix; defaults to
   *        'P<APP_PAGE_ID>_' so the same hook works without args from
   *        any page that follows the convention (e.g. on Page 105 the
   *        prefix becomes 'P105_').
   *
   * @example
   * -- In an APEX page Pre-Rendering "Before Header" Execute Code process:
   * lib_profile_pkg.apex_load_my_profile;
   */
  procedure apex_load_my_profile(
    p_item_prefix in varchar2 default null
  );

  /**
   * APEX-aware save: persists the current authenticated user's profile
   * from page items (same naming convention as apex_load_my_profile).
   *
   * Display email is normalized via NULLIF against the login email — a
   * user typing the login email as their public address saves NULL
   * (= "no separate display email"), keeping state clean.
   *
   * Sets apex_application.g_print_success_message to the localized
   * 'LIB_PROFILE_SAVED' text on success.
   *
   * @param p_item_prefix varchar2 Page-item prefix; defaults to
   *        'P<APP_PAGE_ID>_'.
   *
   * @example
   * -- In an APEX page Processing "Execute Code" process triggered by Save:
   * lib_profile_pkg.apex_save_my_profile;
   */
  procedure apex_save_my_profile(
    p_item_prefix in varchar2 default null
  );

end lib_profile_pkg;
/
