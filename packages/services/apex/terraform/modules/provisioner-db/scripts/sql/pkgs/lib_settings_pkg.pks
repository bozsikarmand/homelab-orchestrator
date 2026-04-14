/**
 * Tenant-scoped key/value settings store.
 *
 * @author Armand Bozsik
 * @created 2026
 */
create or replace package lib_settings_pkg
as

  function get_setting(
    p_tenant_id in number
    , p_key       in varchar2
    , p_default   in varchar2 default null
  ) return varchar2;

  procedure set_setting(
    p_tenant_id in number
    , p_key       in varchar2
    , p_value     in varchar2
  );

  procedure delete_setting(
    p_tenant_id in number
    , p_key       in varchar2
  );

end lib_settings_pkg;
/
