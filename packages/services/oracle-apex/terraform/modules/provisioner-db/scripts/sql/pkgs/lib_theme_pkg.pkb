create or replace package body lib_theme_pkg
as
  /**
   * Theme Management Package Body
   *
   * @author System
   * @created 2025
   */

  /**
   * Manages user theme preferences
   */
  function manage_user_theme(
    p_user_id in lib_users.id%type
    , p_theme_id in number
    , p_style in varchar2
    , p_app_id in number
  ) return number
  is
    l_theme_rec_id number;
    l_exists number;
  begin
    apex_debug.info('==> Managing theme for user ID: %s, app ID: %s', p_user_id, p_app_id);

    -- Check if theme preference already exists
    select count(*)
    into l_exists
    from lib_themes
    where user_id = p_user_id
    and app_id = p_app_id;

    if l_exists > 0 then
      -- Update existing theme
      update lib_themes
      set theme_id = p_theme_id
        , style = p_style
      where user_id = p_user_id
      and app_id = p_app_id
      returning id into l_theme_rec_id;
    else
      -- Insert new theme preference
      insert into lib_themes (
        theme_id
        , user_id
        , style
        , app_id
      ) values (
        p_theme_id
        , p_user_id
        , p_style
        , p_app_id
      ) returning id into l_theme_rec_id;
    end if;

    commit;

    apex_debug.info('==> Theme managed successfully, record ID: %s', l_theme_rec_id);

    return l_theme_rec_id;

  exception
    when others then
      rollback;
      apex_debug.error('==> Error managing user theme: %s', sqlerrm);
      return null;
  end manage_user_theme;

  /**
   * Sets default theme for a user
   */
  procedure set_default_theme(
    p_user_id in lib_users.id%type
    , p_theme_id in number
  )
  is
  begin
    apex_debug.info('==> Setting default theme for user ID: %s', p_user_id);

    -- Update all themes for user to use this theme ID
    update lib_themes
    set theme_id = p_theme_id
    where user_id = p_user_id;

    commit;

    apex_debug.info('==> Default theme set successfully');

  exception
    when others then
      rollback;
      apex_debug.error('==> Error setting default theme: %s', sqlerrm);
  end set_default_theme;

  /**
   * Gets user theme for an application
   */
  function get_user_theme(
    p_user_id in lib_users.id%type
    , p_app_id in number
  ) return varchar2
  is
    l_theme_id number;
    l_style varchar2(100);
    l_theme_json varchar2(4000);
  begin
    select theme_id, style
    into l_theme_id, l_style
    from lib_themes
    where user_id = p_user_id
    and app_id = p_app_id;

    l_theme_json := json_object(
      'theme_id' value l_theme_id
      , 'style' value l_style
      , 'app_id' value p_app_id
    );

    return l_theme_json;

  exception
    when no_data_found then
      return null;
    when others then
      apex_debug.error('==> Error getting user theme: %s', sqlerrm);
      return null;
  end get_user_theme;

  /**
   * Deletes user theme
   */
  procedure delete_user_theme(
    p_user_id in lib_users.id%type
    , p_app_id in number
  )
  is
  begin
    apex_debug.info('==> Deleting theme for user ID: %s, app ID: %s', p_user_id, p_app_id);

    delete from lib_themes
    where user_id = p_user_id
    and app_id = p_app_id;

    commit;

    apex_debug.info('==> Theme deleted successfully');

  exception
    when others then
      rollback;
      apex_debug.error('==> Error deleting user theme: %s', sqlerrm);
  end delete_user_theme;

end lib_theme_pkg;
/
