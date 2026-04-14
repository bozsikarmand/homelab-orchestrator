create or replace package body lib_tenant_pkg
as

  function create_tenant(
    p_name     in varchar2
    , p_slug     in varchar2
    , p_domain   in varchar2 default null
    , p_settings in clob     default null
  ) return number
  is
    l_id number;
  begin
    insert into lib_tenants (name, slug, domain, settings)
    values (p_name, p_slug, p_domain, p_settings)
    returning id into l_id;
    return l_id;
  end create_tenant;

  procedure update_tenant(
    p_tenant_id in number
    , p_name      in varchar2
    , p_slug      in varchar2
    , p_domain    in varchar2 default null
    , p_is_active in number   default 1
  )
  is
  begin
    update lib_tenants
    set name       = p_name,
        slug       = p_slug,
        domain     = p_domain,
        is_active  = p_is_active,
        updated_at = systimestamp
    where id = p_tenant_id;
  end update_tenant;

  procedure enable_module(
    p_tenant_id in number
    , p_module    in varchar2
  )
  is
    l_module_id number;
  begin
    select id into l_module_id from lib_modules where name = p_module;
    insert into lib_tenant_modules (tenant_id, module_id)
    values (p_tenant_id, l_module_id);
  exception
    when dup_val_on_index then null;
  end enable_module;

  procedure disable_module(
    p_tenant_id in number
    , p_module    in varchar2
  )
  is
  begin
    delete from lib_tenant_modules
    where tenant_id = p_tenant_id
      and module_id = (select id from lib_modules where name = p_module);
  end disable_module;

  procedure assign_user(
    p_user_id   in number
    , p_tenant_id in number
  )
  is
  begin
    update lib_users
    set tenant_id = p_tenant_id
    where id = p_user_id;
  end assign_user;

  procedure grant_user_module(
    p_user_id in number
    , p_module  in varchar2
  )
  is
    l_module_id number;
  begin
    select id into l_module_id from lib_modules where name = p_module;
    insert into lib_user_modules (user_id, module_id)
    values (p_user_id, l_module_id);
  exception
    when dup_val_on_index then null;
  end grant_user_module;

  procedure revoke_user_module(
    p_user_id in number
    , p_module  in varchar2
  )
  is
  begin
    delete from lib_user_modules
    where user_id = p_user_id
      and module_id = (select id from lib_modules where name = p_module);
  end revoke_user_module;

  function get_current_tenant_id return number
  is
    l_tenant_id number;
  begin
    select tenant_id into l_tenant_id
    from lib_users
    where id = lib_rbac_pkg.get_current_user_id;
    return l_tenant_id;
  exception
    when no_data_found then return null;
  end get_current_tenant_id;

end lib_tenant_pkg;
/
