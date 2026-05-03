create or replace package body lib_mail_pkg
as
  /**
   * Mail Package Body — thin wrapper around apex_mail
   */

  procedure add_attachment(
    p_mail_id in number
    , p_attachment in blob
    , p_filename in varchar2
    , p_mime_type in varchar2 default 'application/octet-stream'
    , p_content_id in varchar2 default null
  )
  is
  begin
    apex_mail.add_attachment(
      p_mail_id => p_mail_id
      , p_attachment => p_attachment
      , p_filename => p_filename
      , p_mime_type => p_mime_type
      , p_content_id => p_content_id
    );
  end add_attachment;

  procedure push_queue
  is
  begin
    apex_mail.push_queue;
  end push_queue;

  function send(
    p_to in varchar2
    , p_from in varchar2
    , p_subject in varchar2
    , p_body in varchar2
    , p_body_html in varchar2 default null
  ) return number
  is
  begin
    return apex_mail.send(
      p_to        => p_to
      , p_from    => p_from
      , p_body    => p_body
      , p_body_html => p_body_html
      , p_subj    => p_subject
    );
  end send;

end lib_mail_pkg;
/
