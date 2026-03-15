/**
 * Theme Management Package
 * Provides user theme preferences and management
 *
 * @author System
 * @created 2025
 */
create or replace package lib_theme_pkg
as

  /**
   * Manages user theme preferences
   * Creates or updates theme settings for a user
   *
   * @example
   * declare
   *   l_theme_id number;
   * begin
   *   l_theme_id := lib_theme_pkg.manage_user_theme(
   *     p_user_id => 123
   *     , p_theme_id => 42
   *     , p_style => 'DARK'
   *     , p_app_id => 100
   *   );
   * end;
   *
   * @param p_user_id number User ID
   * @param p_theme_id number APEX theme ID
   * @param p_style varchar2 Theme style (LIGHT, DARK, etc.)
   * @param p_app_id number Application ID
   * @return number Theme record ID
   */
  function manage_user_theme(
    p_user_id in lib_users.id%type
    , p_theme_id in number
    , p_style in varchar2
    , p_app_id in number
  ) return number;

  /**
   * Sets default theme for a user
   * Updates user's default theme preference
   *
   * @example
   * lib_theme_pkg.set_default_theme(
   *   p_user_id => 123
   *   , p_theme_id => 42
   * );
   *
   * @param p_user_id number User ID
   * @param p_theme_id number APEX theme ID
   */
  procedure set_default_theme(
    p_user_id in lib_users.id%type
    , p_theme_id in number
  );

  /**
   * Gets user theme for an application
   *
   * @param p_user_id number User ID
   * @param p_app_id number Application ID
   * @return varchar2 JSON with theme settings
   */
  function get_user_theme(
    p_user_id in lib_users.id%type
    , p_app_id in number
  ) return varchar2;

  /**
   * Deletes user theme
   *
   * @param p_user_id number User ID
   * @param p_app_id number Application ID
   */
  procedure delete_user_theme(
    p_user_id in lib_users.id%type
    , p_app_id in number
  );

end lib_theme_pkg;
/
