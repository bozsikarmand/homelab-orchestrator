create or replace package body lib_rbac_pkg
as

  function has_permission(
    p_user_id    in number
    , p_permission in varchar2
  ) return boolean
  is
    l_count number;
  begin
    select count(*) into l_count
    from lib_user_roles ur
    join lib_role_permissions rp on rp.role_id = ur.role_id
    join lib_permissions p on p.id = rp.permission_id
    where ur.user_id = p_user_id
      and p.name = p_permission;

    if l_count > 0 then
      return true;
    end if;

    select count(*) into l_count
    from lib_user_permissions up
    join lib_permissions p on p.id = up.permission_id
    where up.user_id = p_user_id
      and p.name = p_permission;

    return l_count > 0;
  exception
    when others then
      apex_debug.error('==> lib_rbac_pkg.has_permission error: %s', sqlerrm);
      raise;
  end has_permission;

  function has_role(
    p_user_id in number
    , p_role    in varchar2
  ) return boolean
  is
    l_count number;
  begin
    select count(*) into l_count
    from lib_user_roles ur
    join lib_roles r on r.id = ur.role_id
    where ur.user_id = p_user_id
      and r.name = p_role;
    return l_count > 0;
  exception
    when others then
      apex_debug.error('==> lib_rbac_pkg.has_role error: %s', sqlerrm);
      raise;
  end has_role;

  function current_has_permission(
    p_permission in varchar2
  ) return boolean
  is
  begin
    return has_permission(
      p_user_id    => get_current_user_id
      , p_permission => p_permission
    );
  end current_has_permission;

  function current_has_role(
    p_role in varchar2
  ) return boolean
  is
  begin
    return has_role(
      p_user_id => get_current_user_id
      , p_role    => p_role
    );
  end current_has_role;

  procedure assign_role(
    p_user_id in number
    , p_role_id in number
  )
  is
  begin
    insert into lib_user_roles (user_id, role_id)
    values (p_user_id, p_role_id);
  exception
    when dup_val_on_index then null;
  end assign_role;

  procedure remove_role(
    p_user_id in number
    , p_role_id in number
  )
  is
  begin
    delete from lib_user_roles
    where user_id = p_user_id
      and role_id = p_role_id;
  end remove_role;

  function get_user_permissions(
    p_user_id in number
  ) return varchar2
  is
    l_perms varchar2(4000);
  begin
    select listagg(distinct name, ':') within group (order by name)
    into l_perms
    from (
      select p.name
      from lib_user_roles ur
      join lib_role_permissions rp on rp.role_id = ur.role_id
      join lib_permissions p on p.id = rp.permission_id
      where ur.user_id = p_user_id
      union
      select p.name
      from lib_user_permissions up
      join lib_permissions p on p.id = up.permission_id
      where up.user_id = p_user_id
    );
    return l_perms;
  end get_user_permissions;

  function get_current_user_id return number
  is
    l_user_id number;
  begin
    select user_id into l_user_id
    from lib_session
    where apex_session_id = V('APP_SESSION')
      and is_active       = true
      and (expires_at is null or expires_at > systimestamp);
    return l_user_id;
  exception
    when no_data_found then
      return -1;
  end get_current_user_id;

end lib_rbac_pkg;
/
