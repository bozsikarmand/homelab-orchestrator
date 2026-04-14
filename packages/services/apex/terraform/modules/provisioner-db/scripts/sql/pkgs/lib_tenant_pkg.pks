/**
 * Tenant management (generic multi-tenancy).
 * CRUD over lib_tenants and the module-assignment pivots
 * (lib_tenant_modules, lib_user_modules).
 *
 * @author Armand Bozsik
 * @created 2026
 */
create or replace package lib_tenant_pkg
as

  function create_tenant(
    p_name     in varchar2
    , p_slug     in varchar2
    , p_domain   in varchar2 default null
    , p_settings in clob     default null
  ) return number;

  procedure update_tenant(
    p_tenant_id in number
    , p_name      in varchar2
    , p_slug      in varchar2
    , p_domain    in varchar2 default null
    , p_is_active in number   default 1
  );

  procedure enable_module(
    p_tenant_id in number
    , p_module    in varchar2
  );

  procedure disable_module(
    p_tenant_id in number
    , p_module    in varchar2
  );

  procedure assign_user(
    p_user_id   in number
    , p_tenant_id in number
  );

  procedure grant_user_module(
    p_user_id in number
    , p_module  in varchar2
  );

  procedure revoke_user_module(
    p_user_id in number
    , p_module  in varchar2
  );

  -- tenant_id for the current APEX user (via lib_rbac_pkg).
  function get_current_tenant_id return number;

end lib_tenant_pkg;
/
