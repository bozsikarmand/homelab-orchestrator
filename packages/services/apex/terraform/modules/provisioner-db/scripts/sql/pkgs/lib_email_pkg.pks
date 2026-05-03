/**
 * Email templating, sending (via lib_mail_pkg), and logging.
 *
 * @author Armand Bozsik
 * @created 2026
 */
create or replace package lib_email_pkg
as

  -- Render a template body by replacing {{variable}} placeholders.
  -- p_variables is a JSON object: {"name": "John", "date": "2026-01-15"}
  function render_template(
    p_body      in clob
    , p_variables in clob
  ) return clob;

  -- Look up a system template by key + locale (falls back to 'en').
  function get_system_template(
    p_system_key in varchar2
    , p_locale     in varchar2 default 'hu'
    , p_tenant_id  in number   default null
  ) return lib_email_templates%rowtype;

  -- Log an email send attempt (autonomous transaction).
  procedure log_email(
    p_tenant_id   in number   default null
    , p_module      in varchar2 default null
    , p_template_id in number   default null
    , p_schedule_id in number   default null
    , p_recipient   in varchar2
    , p_subject     in varchar2
    , p_status      in varchar2
    , p_error       in varchar2 default null
  );

  -- Render a template + send it via lib_mail_pkg + log the result.
  procedure send_template_email(
    p_template_id in number
    , p_recipient   in varchar2
    , p_variables   in clob     default '{}'
    , p_tenant_id   in number   default null
  );

  -- Send a system template wrapped in a standard HTML layout.
  -- The template stores only text; the HTML wrapper is applied here.
  procedure send_system_email(
    p_system_key  in varchar2
    , p_recipient   in varchar2
    , p_variables   in clob     default '{}'
    , p_locale      in varchar2 default 'hu'
    , p_tenant_id   in number   default null
  );

end lib_email_pkg;
/
