create or replace package body lib_mail_pkg
as
  /**
   * Mail Package Body
   * Implements email sending with APEX_MAIL
   *
   * @author System
   * @created 2025
   */

  /**
   * Adds an attachment to an email
   * Supports both regular attachments and inline attachments (for HTML emails)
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
    if p_content_id is not null then
      apex_debug.info('==> Adding inline attachment: %s (cid:%s) to mail ID: %s',
                     p_filename, p_content_id, p_mail_id);
    else
      apex_debug.info('==> Adding attachment: %s to mail ID: %s', p_filename, p_mail_id);
    end if;

    apex_mail.add_attachment(
      p_mail_id => p_mail_id
      , p_attachment => p_attachment
      , p_filename => p_filename
      , p_mime_type => p_mime_type
      , p_content_id => p_content_id
    );

    apex_debug.info('==> Attachment added successfully');

  exception
    when others then
      apex_debug.error('==> Error adding attachment: %s', sqlerrm);
      raise;
  end add_attachment;

  /**
   * Pushes the email queue to send pending emails
   */
  procedure push_queue
  is
  begin
    apex_debug.info('==> Pushing email queue');

    apex_mail.push_queue;

    apex_debug.info('==> Email queue pushed successfully');

  exception
    when others then
      apex_debug.error('==> Error pushing email queue: %s', sqlerrm);
      raise;
  end push_queue;

  /**
   * Sends an email
   */
  function send(
    p_to in varchar2
    , p_from in varchar2
    , p_subject in varchar2
    , p_body in varchar2
    , p_body_html in varchar2 default null
  ) return number
  is
    l_mail_id number;
  begin
    apex_debug.info('==> Sending email to: %s', p_to);

    -- APEX_MAIL.SEND is a function that returns NUMBER
    l_mail_id := apex_mail.send(
      p_to => p_to,
      p_from => p_from,
      p_body => p_body,
      p_body_html => p_body_html,
      p_subj => p_subject
    );

    apex_debug.info('==> Email queued with mail ID: %s', l_mail_id);

    return l_mail_id;

  exception
    when others then
      apex_debug.error('==> Error sending email: %s', sqlerrm);
      return null;
  end send;

end lib_mail_pkg;
/
