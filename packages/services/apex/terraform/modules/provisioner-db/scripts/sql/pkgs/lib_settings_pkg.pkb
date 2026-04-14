create or replace package body lib_settings_pkg
as

  function get_setting(
    p_tenant_id in number
    , p_key       in varchar2
    , p_default   in varchar2 default null
  ) return varchar2
  is
    l_value varchar2(4000);
  begin
    select setting_value into l_value
    from lib_settings
    where tenant_id = p_tenant_id
      and setting_key = p_key;
    return l_value;
  exception
    when no_data_found then return p_default;
  end get_setting;

  procedure set_setting(
    p_tenant_id in number
    , p_key       in varchar2
    , p_value     in varchar2
  )
  is
  begin
    merge into lib_settings s
    using dual on (s.tenant_id = p_tenant_id and s.setting_key = p_key)
    when matched then
      update set setting_value = p_value, updated_at = systimestamp
    when not matched then
      insert (tenant_id, setting_key, setting_value)
      values (p_tenant_id, p_key, p_value);
  end set_setting;

  procedure delete_setting(
    p_tenant_id in number
    , p_key       in varchar2
  )
  is
  begin
    delete from lib_settings
    where tenant_id = p_tenant_id
      and setting_key = p_key;
  end delete_setting;

end lib_settings_pkg;
/
