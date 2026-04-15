create or replace package body lib_util_pkg
as
  /**
   * Utility Package Body
   *
   * @author System
   * @created 2025
   */

  -- Private helper: sanitize filename for Content-Disposition header
  function sanitize_filename(p_filename in varchar2) return varchar2
  is
    l_sanitized varchar2(4000);
  begin
    if p_filename is null then
      return 'download';
    end if;

    -- Remove path separators and dangerous characters
    l_sanitized := regexp_replace(p_filename, '[/\\:*?"<>|' || chr(0) || chr(10) || chr(13) || ']', '_');
    -- Remove leading/trailing spaces and dots
    l_sanitized := trim(both ' ' from l_sanitized);
    l_sanitized := trim(both '.' from l_sanitized);
    -- Limit length
    l_sanitized := substr(l_sanitized, 1, 255);

    if l_sanitized is null or length(trim(l_sanitized)) = 0 then
      return 'download';
    end if;

    return l_sanitized;
  end sanitize_filename;

  /**
   * Converts BLOB to file for download
   */
  function blob_to_file(
    p_blob in blob
    , p_filename in varchar2
    , p_mime_type in varchar2 default 'application/octet-stream'
  ) return blob
  is
    l_safe_filename varchar2(4000);
  begin
    apex_debug.info('==> Converting BLOB to file: %s', p_filename);

    -- Sanitize filename to prevent header injection
    l_safe_filename := sanitize_filename(p_filename);

    -- Set HTTP headers for file download
    owa_util.mime_header(p_mime_type, false);
    htp.p('Content-Length: ' || dbms_lob.getlength(p_blob));
    htp.p('Content-Disposition: attachment; filename="' || l_safe_filename || '"');
    owa_util.http_header_close;

    -- Return the BLOB
    return p_blob;

  exception
    when others then
      apex_debug.error('==> Error converting BLOB to file: %s', sqlerrm);
      return null;
  end blob_to_file;

  /**
   * Converts file to BLOB
   */
  function file_to_blob(
    p_file_content in blob
  ) return blob
  is
  begin
    apex_debug.info('==> Converting file to BLOB');

    -- Simply return the BLOB content
    -- Additional processing can be added here if needed
    return p_file_content;

  exception
    when others then
      apex_debug.error('==> Error converting file to BLOB: %s', sqlerrm);
      return null;
  end file_to_blob;

  /**
   * Generates a UUID
   */
  function generate_uuid return varchar2
  is
  begin
    return sys_guid();
  end generate_uuid;

  /**
   * Converts CLOB to BLOB
   */
  function clob_to_blob(
    p_clob in clob
  ) return blob
  is
    l_blob blob;
    l_dest_offset integer := 1;
    l_src_offset integer := 1;
    l_lang_context integer := dbms_lob.default_lang_ctx;
    l_warning integer;
  begin
    if p_clob is null then
      return null;
    end if;

    dbms_lob.createtemporary(l_blob, true);

    dbms_lob.converttoblob(
      dest_lob => l_blob
      , src_clob => p_clob
      , amount => dbms_lob.lobmaxsize
      , dest_offset => l_dest_offset
      , src_offset => l_src_offset
      , blob_csid => dbms_lob.default_csid
      , lang_context => l_lang_context
      , warning => l_warning
    );

    return l_blob;

  exception
    when others then
      apex_debug.error('==> Error converting CLOB to BLOB: %s', sqlerrm);
      return null;
  end clob_to_blob;

  /**
   * Converts BLOB to CLOB
   */
  function blob_to_clob(
    p_blob in blob
  ) return clob
  is
    l_clob clob;
    l_dest_offset integer := 1;
    l_src_offset integer := 1;
    l_lang_context integer := dbms_lob.default_lang_ctx;
    l_warning integer;
  begin
    if p_blob is null then
      return null;
    end if;

    dbms_lob.createtemporary(l_clob, true);

    dbms_lob.converttoclob(
      dest_lob => l_clob
      , src_blob => p_blob
      , amount => dbms_lob.lobmaxsize
      , dest_offset => l_dest_offset
      , src_offset => l_src_offset
      , blob_csid => dbms_lob.default_csid
      , lang_context => l_lang_context
      , warning => l_warning
    );

    return l_clob;

  exception
    when others then
      apex_debug.error('==> Error converting BLOB to CLOB: %s', sqlerrm);
      return null;
  end blob_to_clob;

  function generate_random_code(
    p_length   in number   default 10
    , p_alphabet in varchar2 default '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
  ) return varchar2
  is
    l_alpha_len pls_integer := length(p_alphabet);
    l_bytes     raw(4000);
    l_result    varchar2(4000);
    l_idx       pls_integer;
  begin
    if p_length is null or p_length <= 0 then
      raise_application_error(-20001, 'p_length must be > 0');
    end if;
    if l_alpha_len is null or l_alpha_len < 2 then
      raise_application_error(-20002, 'p_alphabet must contain at least 2 chars');
    end if;

    l_bytes := dbms_crypto.randombytes(p_length);
    for i in 1..p_length loop
      l_idx := mod(to_number(rawtohex(utl_raw.substr(l_bytes, i, 1)), 'XX'), l_alpha_len) + 1;
      l_result := l_result || substr(p_alphabet, l_idx, 1);
    end loop;
    return l_result;
  end generate_random_code;

end lib_util_pkg;
/
