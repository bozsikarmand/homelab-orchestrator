create or replace package body lib_profile_pkg
as

  procedure get_profile(
    p_user_id      in  lib_users.id%type
    , p_first_name  out lib_users.first_name%type
    , p_middle_name out lib_users.middle_name%type
    , p_last_name   out lib_users.last_name%type
    , p_email       out lib_users.email_address%type
  )
  is
  begin
    select first_name, middle_name, last_name, email_address
    into   p_first_name, p_middle_name, p_last_name, p_email
    from   lib_users
    where  id = p_user_id;
  exception
    when others then
      apex_debug.error('==> lib_profile_pkg.get_profile error: %s', sqlerrm);
      raise;
  end get_profile;

  procedure update_profile(
    p_user_id     in lib_users.id%type
    , p_first_name  in lib_users.first_name%type
    , p_middle_name in lib_users.middle_name%type default null
    , p_last_name   in lib_users.last_name%type
  )
  is
  begin
    update lib_users
    set    first_name       = p_first_name
         , middle_name      = p_middle_name
         , last_name        = p_last_name
         , last_update_date = systimestamp
    where  id = p_user_id;
  exception
    when others then
      apex_debug.error('==> lib_profile_pkg.update_profile error: %s', sqlerrm);
      raise;
  end update_profile;

  -- Resolve the page-item prefix the APEX caller wants.
  -- Default: 'P<APP_PAGE_ID>_' so that calling the procedure with no
  -- arguments from page N picks up that page's items automatically.
  function resolve_prefix(p_item_prefix in varchar2) return varchar2
  is
  begin
    return nvl(p_item_prefix, 'P' || V('APP_PAGE_ID') || '_');
  end resolve_prefix;

  procedure apex_load_my_profile(
    p_item_prefix in varchar2 default null
  )
  is
    l_prefix  varchar2(30)        := resolve_prefix(p_item_prefix);
    l_user_id lib_users.id%type   := to_number(V('G_USER_ID'));
    l_row     lib_users%rowtype;
  begin
    if l_user_id is null then
      return;
    end if;

    select * into l_row from lib_users where id = l_user_id;

    apex_util.set_session_state(l_prefix || 'ID',                    to_char(l_row.id),           p_commit => false);
    apex_util.set_session_state(l_prefix || 'EMAIL_ADDRESS',         l_row.email_address,         p_commit => false);
    apex_util.set_session_state(l_prefix || 'DISPLAY_EMAIL_ADDRESS', l_row.display_email_address, p_commit => false);
    apex_util.set_session_state(l_prefix || 'FIRST_NAME',            l_row.first_name,            p_commit => false);
    apex_util.set_session_state(l_prefix || 'MIDDLE_NAME',           l_row.middle_name,           p_commit => false);
    apex_util.set_session_state(l_prefix || 'LAST_NAME',             l_row.last_name,             p_commit => false);
    apex_util.set_session_state(l_prefix || 'LOCALE',                l_row.locale,                p_commit => false);
  exception
    when no_data_found then
      null;  -- session has G_USER_ID but no user row — skip silently
    when others then
      apex_debug.error('==> lib_profile_pkg.apex_load_my_profile error: %s', sqlerrm);
      raise;
  end apex_load_my_profile;

  procedure apex_save_my_profile(
    p_item_prefix in varchar2 default null
  )
  is
    l_prefix      varchar2(30)                          := resolve_prefix(p_item_prefix);
    l_user_id     lib_users.id%type                     := to_number(V('G_USER_ID'));
    l_login_email lib_users.email_address%type;
    l_display     lib_users.display_email_address%type;
  begin
    if l_user_id is null then
      raise_application_error(-20100, 'apex_save_my_profile: no authenticated user (G_USER_ID is null)');
    end if;

    -- Read the immutable login email so we can normalize the editable
    -- display email against it (typing the login email as display = NULL).
    select email_address into l_login_email from lib_users where id = l_user_id;
    l_display := nullif(trim(V(l_prefix || 'DISPLAY_EMAIL_ADDRESS')), l_login_email);

    update lib_users
       set display_email_address = l_display,
           first_name            = trim(V(l_prefix || 'FIRST_NAME')),
           middle_name           = trim(V(l_prefix || 'MIDDLE_NAME')),
           last_name             = trim(V(l_prefix || 'LAST_NAME')),
           locale                = V(l_prefix || 'LOCALE'),
           last_update_date      = systimestamp
     where id = l_user_id;

    apex_application.g_print_success_message := apex_lang.message('LIB_PROFILE_SAVED');
  exception
    when others then
      apex_debug.error('==> lib_profile_pkg.apex_save_my_profile error: %s', sqlerrm);
      raise;
  end apex_save_my_profile;

end lib_profile_pkg;
/
