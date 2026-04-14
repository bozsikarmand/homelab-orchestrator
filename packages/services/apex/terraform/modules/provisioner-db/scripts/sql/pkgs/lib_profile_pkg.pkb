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

end lib_profile_pkg;
/
