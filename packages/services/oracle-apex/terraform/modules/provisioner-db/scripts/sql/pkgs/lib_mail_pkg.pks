/**
 * Mail Package for Email Services
 * Provides email sending functionality with attachments and queue management
 *
 * References:
 * - Uses APEX_MAIL or UTL_MAIL for sending emails
 * - Supports attachments and HTML emails
 *
 * @author System
 * @created 2025
 */
create or replace package lib_mail_pkg
as

  /**
   * Adds an attachment to an email
   * Supports both regular attachments and inline attachments (for HTML emails)
   *
   * @example
   * -- Regular attachment
   * lib_mail_pkg.add_attachment(
   *   p_mail_id => l_mail_id
   *   , p_attachment => l_blob
   *   , p_filename => 'document.pdf'
   *   , p_mime_type => 'application/pdf'
   * );
   *
   * @example
   * -- Inline attachment (for use in HTML email as <img src="cid:logo">)
   * lib_mail_pkg.add_attachment(
   *   p_mail_id => l_mail_id
   *   , p_attachment => l_logo_blob
   *   , p_filename => 'logo.png'
   *   , p_mime_type => 'image/png'
   *   , p_content_id => 'logo'
   * );
   *
   * @param p_mail_id number Mail ID from APEX_MAIL
   * @param p_attachment blob Attachment content
   * @param p_filename varchar2 Filename for attachment
   * @param p_mime_type varchar2 MIME type of attachment
   * @param p_content_id varchar2 Content ID for inline attachments (use in HTML as cid:content_id)
   */
  procedure add_attachment(
    p_mail_id in number
    , p_attachment in blob
    , p_filename in varchar2
    , p_mime_type in varchar2 default 'application/octet-stream'
    , p_content_id in varchar2 default null
  );

  /**
   * Pushes the email queue to send pending emails
   *
   * @example
   * lib_mail_pkg.push_queue;
   */
  procedure push_queue;

  /**
   * Sends an email
   * Returns mail ID for adding attachments
   *
   * @example
   * declare
   *   l_mail_id number;
   * begin
   *   l_mail_id := lib_mail_pkg.send(
   *     p_to => 'user@example.com'
   *     , p_from => 'noreply@example.com'
   *     , p_subject => 'Test Email'
   *     , p_body => '<h1>Hello World</h1>'
   *     , p_body_html => '<h1>Hello World</h1>'
   *   );
   * end;
   *
   * @param p_to varchar2 Recipient email address
   * @param p_from varchar2 Sender email address
   * @param p_subject varchar2 Email subject
   * @param p_body varchar2 Plain text body
   * @param p_body_html varchar2 HTML body
   * @return number Mail ID for adding attachments
   */
  function send(
    p_to in varchar2
    , p_from in varchar2
    , p_subject in varchar2
    , p_body in varchar2
    , p_body_html in varchar2 default null
  ) return number;

end lib_mail_pkg;
/
