create or replace package body lib_altcha_pkg
as
  /**
   * Altcha implementation body. See lib_altcha_pkg spec for protocol notes.
   *
   * Replay-protection table: lib_altcha_used (signature pk, used_at).
   *
   * @author System
   * @created 2026
   */

  c_algorithm         constant varchar2(20) := 'SHA-256';
  c_salt_bytes        constant pls_integer  := 16;   -- 32 hex chars
  c_unknown_alg_err   constant pls_integer  := -20801;
  c_bad_payload_err   constant pls_integer  := -20802;
  c_bad_pow_err       constant pls_integer  := -20803;
  c_bad_signature_err constant pls_integer  := -20804;
  c_expired_err       constant pls_integer  := -20805;
  c_replayed_err      constant pls_integer  := -20806;

  -- ===========================================================
  -- Internal crypto helpers
  -- ===========================================================

  /** Lowercase hex SHA-256 of a varchar2 input. */
  function sha256_hex(p_text in varchar2) return varchar2 is
  begin
    return lower(rawtohex(
      dbms_crypto.hash(
        utl_i18n.string_to_raw(p_text, 'AL32UTF8'),
        dbms_crypto.HASH_SH256)));
  end sha256_hex;

  /** Lowercase hex HMAC-SHA256 of input under secret. */
  function hmac_sha256_hex(p_text in varchar2, p_secret in varchar2) return varchar2 is
  begin
    return lower(rawtohex(
      dbms_crypto.mac(
        utl_i18n.string_to_raw(p_text, 'AL32UTF8'),
        dbms_crypto.HMAC_SH256,
        utl_i18n.string_to_raw(p_secret, 'AL32UTF8'))));
  end hmac_sha256_hex;

  /** N random bytes as lowercase hex. */
  function random_hex(p_bytes in pls_integer) return varchar2 is
  begin
    return lower(rawtohex(dbms_crypto.randombytes(p_bytes)));
  end random_hex;

  /** Decode a base64 CLOB → CLOB (the embedded UTF-8 JSON). */
  function b64_decode(p_b64 in clob) return clob is
    l_clean       clob;
    l_blob        blob;
    l_clob        clob;
    l_chunk       varchar2(32760);
    l_pos         integer := 1;
    l_remain      integer;
    l_dest_offset integer := 1;
    l_src_offset  integer := 1;
    l_lang_ctx    integer := dbms_lob.default_lang_ctx;
    l_warning     integer;
  begin
    -- Strip whitespace; some clients line-wrap.
    l_clean := regexp_replace(p_b64, '[[:space:]]+', '');
    l_remain := nvl(dbms_lob.getlength(l_clean), 0);
    if l_remain = 0 then
      return null;
    end if;

    dbms_lob.createtemporary(l_blob, true);
    while l_pos <= l_remain loop
      -- Use a multiple of 4 to keep base64 quanta aligned.
      l_chunk := dbms_lob.substr(l_clean, 32760, l_pos);
      dbms_lob.append(l_blob,
        utl_encode.base64_decode(utl_raw.cast_to_raw(l_chunk)));
      l_pos := l_pos + length(l_chunk);
    end loop;

    dbms_lob.createtemporary(l_clob, true);
    dbms_lob.converttoclob(
      dest_lob     => l_clob,
      src_blob     => l_blob,
      amount       => dbms_lob.lobmaxsize,
      dest_offset  => l_dest_offset,
      src_offset   => l_src_offset,
      blob_csid    => nls_charset_id('AL32UTF8'),
      lang_context => l_lang_ctx,
      warning      => l_warning);
    dbms_lob.freetemporary(l_blob);
    return l_clob;
  end b64_decode;

  /** Pull ?expires=N from an Altcha salt (returns NULL if not present). */
  function extract_expires(p_salt in varchar2) return number is
    l_q  pls_integer;
    l_v  varchar2(32);
  begin
    if p_salt is null then return null; end if;
    l_q := instr(p_salt, '?');
    if l_q = 0 then return null; end if;
    l_v := regexp_substr(substr(p_salt, l_q + 1), 'expires=([0-9]+)', 1, 1, null, 1);
    return to_number(l_v);
  exception
    when others then return null;
  end extract_expires;

  -- ===========================================================
  -- Public: create_challenge
  -- ===========================================================

  function create_challenge(
    p_secret      in varchar2,
    p_max_number  in number   default 1000000,
    p_expiry_secs in number   default 600
  ) return t_challenge
  is
    l_out         t_challenge;
    l_secret_num  integer;
    l_expires_at  integer;
  begin
    if p_secret is null or length(p_secret) < 16 then
      raise_application_error(-20800, 'lib_altcha_pkg.create_challenge: secret must be >= 16 chars');
    end if;

    -- Random 1..max_number is the answer the client must rediscover.
    l_secret_num := mod(to_number(rawtohex(dbms_crypto.randombytes(8)), 'XXXXXXXXXXXXXXXX'),
                        greatest(p_max_number, 1)) + 1;

    -- Salt: 16 random bytes hex + ?expires=<unix> (Altcha v2 convention).
    l_expires_at := round((cast(systimestamp at time zone 'UTC' as date) - date '1970-01-01') * 86400)
                  + greatest(nvl(p_expiry_secs, 600), 60);
    l_out.salt   := random_hex(c_salt_bytes) || '?expires=' || l_expires_at;

    l_out.algorithm  := c_algorithm;
    l_out.max_number := p_max_number;
    l_out.challenge  := sha256_hex(l_out.salt || to_char(l_secret_num));
    l_out.signature  := hmac_sha256_hex(l_out.challenge, p_secret);

    return l_out;
  end create_challenge;

  function create_challenge_json(
    p_secret      in varchar2,
    p_max_number  in number   default 1000000,
    p_expiry_secs in number   default 600
  ) return clob
  is
    l_c t_challenge;
  begin
    l_c := create_challenge(p_secret, p_max_number, p_expiry_secs);
    return apex_string.format(
      '{"algorithm":"%0","challenge":"%1","maxnumber":%2,"salt":"%3","signature":"%4"}',
      l_c.algorithm, l_c.challenge,
      to_char(l_c.max_number),
      l_c.salt, l_c.signature);
  end create_challenge_json;

  -- ===========================================================
  -- Verification core (returns the failure code or NULL on success)
  -- ===========================================================

  function verify_internal(
    p_payload_b64  in clob,
    p_secret       in varchar2,
    p_check_replay in boolean
  ) return pls_integer
  is
    l_json     clob;
    l_alg      varchar2(20);
    l_chal     varchar2(200);
    l_salt     varchar2(400);
    l_num      number;
    l_sig      varchar2(200);
    l_expires  number;
    l_now_unix number;
    l_dummy    pls_integer;
  begin
    if p_payload_b64 is null or length(p_payload_b64) = 0 then
      return c_bad_payload_err;
    end if;

    -- 1. base64 → JSON
    begin
      l_json := b64_decode(p_payload_b64);
    exception when others then
      return c_bad_payload_err;
    end;

    -- 2. parse JSON
    begin
      apex_json.parse(l_json);
      l_alg  := apex_json.get_varchar2('algorithm');
      l_chal := apex_json.get_varchar2('challenge');
      l_salt := apex_json.get_varchar2('salt');
      l_num  := apex_json.get_number('number');
      l_sig  := apex_json.get_varchar2('signature');
    exception when others then
      return c_bad_payload_err;
    end;

    if l_alg is null or l_chal is null or l_salt is null or l_num is null or l_sig is null then
      return c_bad_payload_err;
    end if;
    if upper(l_alg) != c_algorithm then
      return c_unknown_alg_err;
    end if;

    -- 3. proof-of-work check
    if sha256_hex(l_salt || to_char(trunc(l_num))) != lower(l_chal) then
      return c_bad_pow_err;
    end if;

    -- 4. signature check
    if hmac_sha256_hex(l_chal, p_secret) != lower(l_sig) then
      return c_bad_signature_err;
    end if;

    -- 5. expiry (if salt has ?expires=)
    l_expires := extract_expires(l_salt);
    if l_expires is not null then
      l_now_unix := round((cast(systimestamp at time zone 'UTC' as date) - date '1970-01-01') * 86400);
      if l_expires < l_now_unix then
        return c_expired_err;
      end if;
    end if;

    -- 6. replay
    if p_check_replay then
      begin
        select 1 into l_dummy from lib_altcha_used where signature = l_sig;
        return c_replayed_err;   -- found → already used
      exception when no_data_found then
        insert into lib_altcha_used (signature, used_at)
        values (l_sig, systimestamp);
        commit;
      end;
    end if;

    return null;   -- success
  end verify_internal;

  function verify_solution(
    p_payload_b64  in clob,
    p_secret       in varchar2,
    p_check_replay in boolean default true
  ) return boolean
  is
  begin
    return verify_internal(p_payload_b64, p_secret, p_check_replay) is null;
  end verify_solution;

  procedure verify_solution_strict(
    p_payload_b64  in clob,
    p_secret       in varchar2,
    p_check_replay in boolean default true
  )
  is
    l_err pls_integer;
  begin
    l_err := verify_internal(p_payload_b64, p_secret, p_check_replay);
    if l_err is null then return; end if;

    case l_err
      when c_bad_payload_err   then raise_application_error(c_bad_payload_err,   'Altcha: malformed payload');
      when c_unknown_alg_err   then raise_application_error(c_unknown_alg_err,   'Altcha: unsupported algorithm');
      when c_bad_pow_err       then raise_application_error(c_bad_pow_err,       'Altcha: invalid proof-of-work');
      when c_bad_signature_err then raise_application_error(c_bad_signature_err, 'Altcha: signature mismatch');
      when c_expired_err       then raise_application_error(c_expired_err,       'Altcha: challenge expired');
      when c_replayed_err      then raise_application_error(c_replayed_err,      'Altcha: challenge already used');
      else                          raise_application_error(-20899, 'Altcha: verification failed (' || l_err || ')');
    end case;
  end verify_solution_strict;

  -- ===========================================================
  -- Maintenance
  -- ===========================================================

  procedure purge_used(p_keep_seconds in number default 86400)
  is
  begin
    delete from lib_altcha_used
    where used_at < systimestamp - numtodsinterval(greatest(p_keep_seconds, 60), 'second');
    commit;
  end purge_used;

end lib_altcha_pkg;
/
