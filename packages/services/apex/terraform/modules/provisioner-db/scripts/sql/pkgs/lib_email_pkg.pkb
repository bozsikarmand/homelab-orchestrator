create or replace package body lib_email_pkg
as

  function render_template(
    p_body      in clob
    , p_variables in clob
  ) return clob
  is
    l_result clob := p_body;
    l_obj    json_object_t;
    l_keys   json_key_list;
    l_key    varchar2(200);
    l_val    varchar2(4000);
  begin
    if p_variables is null or p_variables = '{}' then
      return l_result;
    end if;

    l_obj  := json_object_t.parse(p_variables);
    l_keys := l_obj.get_keys;

    for i in 1..l_keys.count loop
      l_key := l_keys(i);
      l_val := l_obj.get_string(l_key);
      l_result := replace(l_result, '{{' || l_key || '}}', htf.escape_sc(l_val));
      l_result := replace(l_result, '{{raw_' || l_key || '}}', l_val);
    end loop;

    return l_result;
  end render_template;

  function get_system_template(
    p_system_key in varchar2
    , p_locale     in varchar2 default 'hu'
    , p_tenant_id  in number   default null
  ) return lib_email_templates%rowtype
  is
    l_tpl lib_email_templates%rowtype;
  begin
    -- Exact locale + tenant
    begin
      select * into l_tpl
      from lib_email_templates
      where system_key = p_system_key
        and locale = p_locale
        and (tenant_id = p_tenant_id or (tenant_id is null and p_tenant_id is null))
        and is_system = 1
        and rownum = 1;
      return l_tpl;
    exception when no_data_found then null;
    end;

    -- Global locale
    begin
      select * into l_tpl
      from lib_email_templates
      where system_key = p_system_key
        and locale = p_locale
        and tenant_id is null
        and is_system = 1
        and rownum = 1;
      return l_tpl;
    exception when no_data_found then null;
    end;

    -- English fallback
    select * into l_tpl
    from lib_email_templates
    where system_key = p_system_key
      and locale = 'en'
      and tenant_id is null
      and is_system = 1
      and rownum = 1;
    return l_tpl;
  end get_system_template;

  procedure log_email(
    p_tenant_id   in number   default null
    , p_module      in varchar2 default null
    , p_template_id in number   default null
    , p_schedule_id in number   default null
    , p_recipient   in varchar2
    , p_subject     in varchar2
    , p_status      in varchar2
    , p_error       in varchar2 default null
  )
  is
    pragma autonomous_transaction;
  begin
    insert into lib_email_logs (
      tenant_id, module, template_id, schedule_id,
      recipient, subject, status, error_message,
      sent_at
    ) values (
      p_tenant_id, p_module, p_template_id, p_schedule_id,
      p_recipient, p_subject, p_status, p_error,
      case when p_status = 'sent' then systimestamp end
    );
    commit;
  end log_email;

  procedure send_template_email(
    p_template_id in number
    , p_recipient   in varchar2
    , p_variables   in clob     default '{}'
    , p_tenant_id   in number   default null
  )
  is
    l_tpl     lib_email_templates%rowtype;
    l_body    clob;
    l_subject varchar2(500);
    l_result  number;
  begin
    select * into l_tpl from lib_email_templates where id = p_template_id;

    l_subject := l_tpl.subject;
    l_body    := render_template(l_tpl.body, p_variables);

    l_result := lib_mail_pkg.send(
      p_to        => p_recipient
      , p_from      => null
      , p_subject   => l_subject
      , p_body      => l_body
      , p_body_html => l_body
    );

    log_email(
      p_tenant_id   => p_tenant_id
      , p_module      => l_tpl.module
      , p_template_id => p_template_id
      , p_recipient   => p_recipient
      , p_subject     => l_subject
      , p_status      => 'sent'
    );
  exception
    when others then
      log_email(
        p_tenant_id   => p_tenant_id
        , p_module      => l_tpl.module
        , p_template_id => p_template_id
        , p_recipient   => p_recipient
        , p_subject     => l_subject
        , p_status      => 'failed'
        , p_error       => sqlerrm
      );
      raise;
  end send_template_email;

  procedure send_system_email(
    p_system_key  in varchar2
    , p_recipient   in varchar2
    , p_variables   in clob     default '{}'
    , p_locale      in varchar2 default 'hu'
    , p_tenant_id   in number   default null
  )
  is
    l_tpl     lib_email_templates%rowtype;
    l_subject varchar2(500);
    l_body    clob;
    l_html    clob;
    l_result  number;
  begin
    l_tpl := get_system_template(
      p_system_key => p_system_key
      , p_locale     => p_locale
      , p_tenant_id  => p_tenant_id
    );

    if l_tpl.id is null then
      raise_application_error(-20001, 'Email template not found: ' || p_system_key);
    end if;

    l_subject := render_template(l_tpl.subject, p_variables);
    l_body    := render_template(l_tpl.body, p_variables);

    -- HTML wrapper: template stores only text, layout is code
    l_html := '<!DOCTYPE html>'
      || '<html><head><meta charset="UTF-8"></head>'
      || '<body style="font-family: Arial, sans-serif; padding: 20px; background-color: #f5f5f5;">'
      || '<div style="max-width: 600px; margin: 0 auto; background-color: #fff; padding: 30px; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">'
      || '<h2 style="color: #333; border-bottom: 2px solid #10B981; padding-bottom: 10px; margin-top: 0;">' || htf.escape_sc(l_subject) || '</h2>'
      || '<div style="color: #555; line-height: 1.6; font-size: 16px;">' || l_body || '</div>'
      || '<hr style="border: none; border-top: 1px solid #eee; margin: 30px 0;">'
      || '<p style="color: #999; font-size: 12px; margin-bottom: 0;">Nexus | ' || htf.escape_sc(l_tpl.name) || '</p>'
      || '</div></body></html>';

    l_result := lib_mail_pkg.send(
      p_to        => p_recipient
      , p_from      => 'noreply@apex.armands.dev'
      , p_subject   => l_subject
      , p_body      => l_body
      , p_body_html => l_html
    );

    lib_mail_pkg.push_queue;

    log_email(
      p_tenant_id   => p_tenant_id
      , p_module      => l_tpl.module
      , p_template_id => l_tpl.id
      , p_recipient   => p_recipient
      , p_subject     => l_subject
      , p_status      => 'sent'
    );
  exception
    when others then
      log_email(
        p_tenant_id   => p_tenant_id
        , p_module      => l_tpl.module
        , p_template_id => l_tpl.id
        , p_recipient   => p_recipient
        , p_subject     => l_subject
        , p_status      => 'failed'
        , p_error       => sqlerrm
      );
      raise;
  end send_system_email;

end lib_email_pkg;
/
