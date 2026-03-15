create or replace package body lib_hibp_pkg
as
  /**
   * HIBP (Have I Been Pwned) Integration Package Body
   * Implements password breach checking via Pwned Passwords API
   *
   * K-anonymity model:
   *   1. SHA-1 hash the password → uppercase hex string (40 chars)
   *   2. Split into prefix (first 5 chars) and suffix (remaining 35 chars)
   *   3. Send prefix to API: GET https://api.pwnedpasswords.com/range/{prefix}
   *   4. API returns list of matching suffixes with breach counts
   *   5. Check if our suffix appears in the response
   *
   * @author System
   * @created 2025
   */

  -- HIBP API base URL
  gc_api_url constant varchar2(100) := 'https://api.pwnedpasswords.com/range/';

  /**
   * Computes SHA-1 hash of a password and returns uppercase hex string
   */
  function sha1_hex(
    p_password in varchar2
  ) return varchar2
  is
    l_hash_raw raw(20);
  begin
    l_hash_raw := dbms_crypto.hash(
      src => utl_raw.cast_to_raw(p_password)
      , typ => dbms_crypto.hash_sh1
    );

    return upper(rawtohex(l_hash_raw));
  end sha1_hex;

  /**
   * Calls the HIBP Pwned Passwords API and parses the response
   * Returns the breach count for the given password, or 0 if not found / API error
   */
  function query_hibp_api(
    p_hash_prefix in varchar2
    , p_hash_suffix in varchar2
  ) return number
  is
    l_response clob;
    l_line varchar2(4000);
    l_suffix varchar2(35);
    l_count_str varchar2(20);
    l_colon_pos number;
    l_start_pos number := 1;
    l_end_pos number;
    l_response_length number;
  begin
    -- Call the HIBP API
    l_response := apex_web_service.make_rest_request(
      p_url => gc_api_url || p_hash_prefix
      , p_http_method => 'GET'
    );

    if l_response is null then
      return 0;
    end if;

    l_response_length := length(l_response);

    -- Parse response line by line (format: SUFFIX:COUNT\r\n)
    loop
      exit when l_start_pos > l_response_length;

      -- Find end of line
      l_end_pos := instr(l_response, chr(10), l_start_pos);

      if l_end_pos = 0 then
        l_line := substr(l_response, l_start_pos);
        l_start_pos := l_response_length + 1;
      else
        l_line := substr(l_response, l_start_pos, l_end_pos - l_start_pos);
        l_start_pos := l_end_pos + 1;
      end if;

      -- Remove carriage return if present
      l_line := rtrim(l_line, chr(13));

      -- Skip empty lines
      if l_line is null then
        continue;
      end if;

      -- Parse SUFFIX:COUNT
      l_colon_pos := instr(l_line, ':');

      if l_colon_pos > 0 then
        l_suffix := substr(l_line, 1, l_colon_pos - 1);

        -- Compare suffix (case-insensitive)
        if upper(l_suffix) = upper(p_hash_suffix) then
          l_count_str := substr(l_line, l_colon_pos + 1);
          return to_number(trim(l_count_str));
        end if;
      end if;
    end loop;

    -- Password not found in breaches
    return 0;

  exception
    when others then
      -- Graceful degradation: API failure should not block password validation
      apex_debug.warn('==> HIBP API call failed (non-blocking): %s', sqlerrm);
      return 0;
  end query_hibp_api;

  /**
   * Checks if a password has been found in known data breaches
   */
  function check_password_pwned(
    p_password in varchar2
  ) return boolean
  is
  begin
    return get_password_breach_count(p_password) > 0;
  end check_password_pwned;

  /**
   * Gets the number of times a password appears in known data breaches
   */
  function get_password_breach_count(
    p_password in varchar2
  ) return number
  is
    l_sha1_hash varchar2(40);
    l_prefix varchar2(5);
    l_suffix varchar2(35);
  begin
    if p_password is null then
      return 0;
    end if;

    -- Compute SHA-1 hash
    l_sha1_hash := sha1_hex(p_password);

    -- Split into prefix and suffix
    l_prefix := substr(l_sha1_hash, 1, 5);
    l_suffix := substr(l_sha1_hash, 6);

    apex_debug.info('==> HIBP check for password hash prefix: %s', l_prefix);

    -- Query the API
    return query_hibp_api(l_prefix, l_suffix);

  exception
    when others then
      -- Graceful degradation
      apex_debug.warn('==> HIBP password check failed (non-blocking): %s', sqlerrm);
      return 0;
  end get_password_breach_count;

end lib_hibp_pkg;
/
