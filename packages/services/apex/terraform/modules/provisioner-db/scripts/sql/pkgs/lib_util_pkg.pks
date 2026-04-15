/**
 * Utility Package for Common Functions
 * Provides file conversion and utility functions
 *
 * @author System
 * @created 2025
 */
create or replace package lib_util_pkg
as

  /**
   * Converts BLOB to file for download
   * Returns file content for web download
   *
   * @example
   * declare
   *   l_file blob;
   * begin
   *   l_file := lib_util_pkg.blob_to_file(
   *     p_blob => l_document_blob
   *     , p_filename => 'document.pdf'
   *     , p_mime_type => 'application/pdf'
   *   );
   * end;
   *
   * @param p_blob blob BLOB content
   * @param p_filename varchar2 Filename for download
   * @param p_mime_type varchar2 MIME type
   * @return blob File content
   */
  function blob_to_file(
    p_blob in blob
    , p_filename in varchar2
    , p_mime_type in varchar2 default 'application/octet-stream'
  ) return blob;

  /**
   * Converts file to BLOB
   * Reads uploaded file and returns BLOB
   *
   * @example
   * declare
   *   l_blob blob;
   * begin
   *   l_blob := lib_util_pkg.file_to_blob(
   *     p_file_content => :P1_FILE
   *   );
   * end;
   *
   * @param p_file_content blob File content from upload
   * @return blob BLOB content
   */
  function file_to_blob(
    p_file_content in blob
  ) return blob;

  /**
   * Generates a UUID
   *
   * @return varchar2 UUID string
   */
  function generate_uuid return varchar2;

  /**
   * Converts CLOB to BLOB
   *
   * @param p_clob clob CLOB content
   * @return blob BLOB content
   */
  function clob_to_blob(
    p_clob in clob
  ) return blob;

  /**
   * Converts BLOB to CLOB
   *
   * @param p_blob blob BLOB content
   * @return clob CLOB content
   */
  function blob_to_clob(
    p_blob in blob
  ) return clob;

  /**
   * Generates a cryptographically secure random code from a given alphabet.
   * Used by lib_mfa_pkg for recovery codes; usable for any case where a
   * short human-typable token is needed.
   *
   * @param p_length number Total characters in the output (default 10)
   * @param p_alphabet varchar2 Allowed characters (default Crockford-safe
   *   alphanumerics — no 0/O/1/I/L confusion)
   * @return varchar2 Random code
   */
  function generate_random_code(
    p_length   in number   default 10
    , p_alphabet in varchar2 default '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
  ) return varchar2;

end lib_util_pkg;
/
