SET DEFINE OFF;
create or replace package body lib_mfa_pkg
as
  /**
   * Multi-Factor Authentication Package Body
   * Implements TOTP, email tokens, recovery codes
   *
   * Based on oos_util_totp implementation
   *
   * @author System
   * @created 2025
   */

  -- Constants
  gc_base32 constant varchar2(32) := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  gc_step constant number := 30;
  gc_min_secret_length constant number := 8;
  gc_max_secret_length constant number := 64;
  gc_min_token_length constant number := 6;
  gc_max_token_length constant number := 64;
  -- Cached MFA encryption key (loaded from LIB_CONFIG table on first use)
  g_mfa_encryption_key varchar2(64) := null;

  -- Private function to get MFA encryption key from config table
  function get_mfa_encryption_key return varchar2
  is
    l_key varchar2(64);
  begin
    if g_mfa_encryption_key is not null then
      return g_mfa_encryption_key;
    end if;

    select config_value into l_key
    from lib_config
    where config_key = 'MFA_ENCRYPTION_KEY';

    g_mfa_encryption_key := l_key;
    return l_key;
  exception
    when no_data_found then
      raise_application_error(-20010, 'MFA_ENCRYPTION_KEY not found in LIB_CONFIG table');
  end get_mfa_encryption_key;

  -- Private helper function: convert number to binary
  function to_binary(p_num in number) return varchar2
  is
    l_szbin varchar2(8);
    l_nrem number := p_num;
  begin
    if p_num = 0 then
      return '0';
    end if;

    while l_nrem > 0 loop
      l_szbin := mod(l_nrem, 2) || l_szbin;
      l_nrem := trunc(l_nrem / 2);
    end loop;
    return l_szbin;
  end to_binary;

  -- Private helper function: generate cryptographically secure random string
  function generate_random_string(p_length in number default 32) return varchar2
  is
    l_chars varchar2(62) := 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    l_result varchar2(4000);
    l_random_bytes raw(256);
    l_byte_val number;
    l_actual_length number;
    l_chars_len number := length(l_chars);
  begin
    -- Input validation
    if p_length is null or p_length < gc_min_token_length or p_length > gc_max_token_length then
      raise_application_error(-20001, 'Invalid length: must be between ' || gc_min_token_length || ' and ' || gc_max_token_length);
    end if;

    l_actual_length := least(p_length, 256);
    l_random_bytes := dbms_crypto.randombytes(l_actual_length);

    -- Pre-allocate result string for better performance
    l_result := '';
    for i in 1..l_actual_length loop
      l_byte_val := to_number(rawtohex(utl_raw.substr(l_random_bytes, i, 1)), 'XX');
      l_result := l_result || substr(l_chars, mod(l_byte_val, l_chars_len) + 1, 1);
    end loop;

    return l_result;
  end generate_random_string;

  /**
   * Generates a secret key for TOTP using cryptographically secure random
   */
  function generate_secret(p_length in number default 16) return varchar2
  is
    l_secret varchar2(32767);
    l_random_bytes raw(256);
    l_byte_val number;
    l_actual_length number;
    l_base32_len number := length(gc_base32);
  begin
    -- Input validation
    if p_length is null or p_length < gc_min_secret_length or p_length > gc_max_secret_length then
      raise_application_error(-20002, 'Invalid secret length: must be between ' || gc_min_secret_length || ' and ' || gc_max_secret_length);
    end if;

    l_actual_length := least(p_length, 64);
    l_random_bytes := dbms_crypto.randombytes(l_actual_length);

    l_secret := '';
    for i in 1..l_actual_length loop
      l_byte_val := to_number(rawtohex(utl_raw.substr(l_random_bytes, i, 1)), 'XX');
      l_secret := l_secret || substr(gc_base32, mod(l_byte_val, l_base32_len) + 1, 1);
    end loop;

    return l_secret;
  end generate_secret;

  /**
   * Formats a key URI for QR code generation
   */
  function format_key_uri(
    p_type in number default null
    , p_label_accountname in varchar2
    , p_label_issuer in varchar2
    , p_secret in varchar2
    , p_issuer in varchar2 default null
    , p_algorithm in varchar2 default null
    , p_digits in number default null
    , p_counter in number default null
    , p_period in number default null
  ) return varchar2
  is
    l_url varchar2(32767);
    l_issuer varchar2(32767);
    l_label varchar2(32767);
  begin
    l_url := 'otpauth://#TYPE#/#LABEL#?secret=#SECRET#&issuer=#ISSUER#';

    l_label :=
      case
        when p_label_issuer is not null then '#ISSUER#:#ACCOUNTNAME#'
        else '#ACCOUNTNAME#'
      end;

    -- Set the issuer. Remove illegal characters
    l_issuer := regexp_replace(coalesce(p_label_issuer, p_issuer), ':|;', '');

    l_label := replace(l_label, '#ISSUER#', l_issuer);
    l_label := replace(l_label, '#ACCOUNTNAME#', p_label_accountname);

    l_url := replace(l_url, '#TYPE#', 'totp');
    l_url := replace(l_url, '#LABEL#', utl_url.escape(url => l_label));
    l_url := replace(l_url, '#SECRET#', p_secret);
    l_url := replace(l_url, '#ISSUER#', utl_url.escape(url => l_issuer));

    return l_url;
  end format_key_uri;

  /**
   * Generates a time-based OTP
   */
  function generate_otp(
    p_secret in varchar2
    , p_offset in number default 0
  ) return varchar2
  is
    l_szbits varchar2(500);
    l_sztmp varchar2(500);
    l_sztmp2 varchar2(500);
    l_npos number;
    l_nepoch number(38);
    l_szepoch varchar2(16);
    l_rhmac raw(100);
    l_noffset number;
    l_npart1 number;
    l_npart2 number := 2147483647;
    l_current_timestamp timestamp with time zone;
  begin
    for c in 1..length(p_secret) loop
      l_npos := instr(gc_base32, substr(p_secret, c, 1)) - 1;
      l_szbits := l_szbits || lpad(to_binary(l_npos), 5, '0');
    end loop;

    l_npos := 1;

    while l_npos < length(l_szbits) loop
      select ltrim(
        to_char(
          bin_to_num(
            to_number(substr(l_szbits, l_npos, 1))
            , to_number(substr(l_szbits, l_npos + 1, 1))
            , to_number(substr(l_szbits, l_npos + 2, 1))
            , to_number(substr(l_szbits, l_npos + 3, 1))
          )
          , 'x'
        )
      ) into l_sztmp2
      from dual;

      l_sztmp := l_sztmp || l_sztmp2;
      l_npos := l_npos + 4;
    end loop;

    l_current_timestamp := current_timestamp;
    l_nepoch := extract(day from (l_current_timestamp - timestamp '1970-01-01 00:00:00 +00:00')) * 86400
      + extract(hour from (l_current_timestamp - timestamp '1970-01-01 00:00:00 +00:00')) * 3600
      + extract(minute from (l_current_timestamp - timestamp '1970-01-01 00:00:00 +00:00')) * 60
      + extract(second from (l_current_timestamp - timestamp '1970-01-01 00:00:00 +00:00'))
      + p_offset;

    l_szepoch := lpad(
      ltrim(
        to_char(floor(l_nepoch / gc_step), 'xxxxxxxxxxxxxxxx')
      )
      , 16
      , '0'
    );

    -- Use DBMS_CRYPTO for HMAC
    l_rhmac := dbms_crypto.mac(
      src => hextoraw(l_szepoch)
      , typ => dbms_crypto.hmac_sh1
      , key => hextoraw(l_sztmp)
    );

    l_noffset := to_number(substr(rawtohex(l_rhmac), -1, 1), 'x');
    l_npart1 := to_number(substr(rawtohex(l_rhmac), l_noffset * 2 + 1, 8), 'xxxxxxxx');

    return substr(to_char(bitand(l_npart1, l_npart2)), -6, 6);
  end generate_otp;

  /**
   * Validates a time-based OTP
   */
  function validate_otp(
    p_secret in varchar2
    , p_otp in number
    , p_skew in number default 30
  ) return number
  is
    l_ticks number;
    l_offset number;
  begin
    l_ticks := floor(p_skew / gc_step);
    l_offset := -(l_ticks * gc_step);

    while l_offset <= l_ticks * gc_step loop
      if p_otp = to_number(generate_otp(p_secret => p_secret, p_offset => l_offset)) then
        return 1;
      else
        l_offset := l_offset + gc_step;
      end if;
    end loop;

    return 0;
  end validate_otp;

  /**
   * Adds an authenticator for a user
   * Encrypts the secret before storage for security
   */
  function add_authenticator(
    p_user_id in lib_users.id%type
    , p_secret in varchar2
  ) return number
  is
    l_authenticator_id number;
    l_encrypted_secret varchar2(4000);
  begin
    -- Encrypt the secret before storing
    l_encrypted_secret := lib_crypto_pkg.encrypt(p_secret, get_mfa_encryption_key);

    insert into lib_authenticator (user_id, secret)
    values (p_user_id, l_encrypted_secret)
    returning id into l_authenticator_id;

    return l_authenticator_id;
  exception
    when others then
      apex_debug.error('==> Error adding authenticator: %s', sqlerrm);
      raise;
  end add_authenticator;

  /**
   * Removes an authenticator for a user
   */
  procedure remove_authenticator(
    p_user_id in lib_users.id%type
    , p_authenticator_id in number
  )
  is
  begin
    delete from lib_authenticator
    where id = p_authenticator_id
    and user_id = p_user_id;
  exception
    when others then
      apex_debug.error('==> Error removing authenticator: %s', sqlerrm);
      raise;
  end remove_authenticator;

  /**
   * Checks MFA status for a user
   */
  function check_mfa_status(
    p_user_id in lib_users.id%type
  ) return varchar2
  is
    l_is_mfa_active boolean;
    l_has_authenticator number;
    l_has_recovery_codes number;
  begin
    select is_mfa_active into l_is_mfa_active
    from lib_users
    where id = p_user_id;

    select count(*) into l_has_authenticator
    from lib_authenticator
    where user_id = p_user_id;

    select count(*) into l_has_recovery_codes
    from lib_recovery_codes
    where user_id = p_user_id
    and is_active = true;

    return json_object(
      'is_mfa_active' value case when l_is_mfa_active then 'true' else 'false' end
      , 'has_authenticator' value case when l_has_authenticator > 0 then 'true' else 'false' end
      , 'recovery_codes_count' value l_has_recovery_codes
    );
  exception
    when others then
      return null;
  end check_mfa_status;

  /**
   * Enables MFA for a user
   */
  procedure enable_mfa_on_user(p_user_id in lib_users.id%type)
  is
  begin
    update lib_users
    set is_mfa_active = true
    where id = p_user_id;
  end enable_mfa_on_user;

  /**
   * Disables MFA for a user
   */
  procedure disable_mfa_on_user(p_user_id in lib_users.id%type)
  is
  begin
    update lib_users
    set is_mfa_active = false
    where id = p_user_id;
  end disable_mfa_on_user;

  /**
   * Manages MFA authentication type for user
   */
  function manage_mfa_auth_type_user(
    p_user_id in lib_users.id%type
    , p_auth_type in varchar2
    , p_auth_order in number
  ) return number
  is
    l_id number;
    l_exists number;
  begin
    -- Check if entry already exists
    select count(*) into l_exists
    from lib_mfa_auth_types_user
    where user_id = p_user_id
    and auth_type = p_auth_type;

    if l_exists > 0 then
      -- Update existing entry
      update lib_mfa_auth_types_user
      set auth_order = p_auth_order
        , is_enabled = true
        , updated_at = systimestamp
      where user_id = p_user_id
      and auth_type = p_auth_type
      returning id into l_id;
    else
      -- Insert new entry
      insert into lib_mfa_auth_types_user (user_id, auth_type, auth_order, is_enabled)
      values (p_user_id, p_auth_type, p_auth_order, true)
      returning id into l_id;
    end if;

    return l_id;
  exception
    when others then
      apex_debug.error('==> Error managing MFA auth type: %s', sqlerrm);
      raise;
  end manage_mfa_auth_type_user;

  /**
   * Generates a token for email/SMS MFA
   */
  function generate_token(
    p_user_id in lib_users.id%type
    , p_token_type in varchar2 default 'EMAIL'
    , p_expiry_minutes in number default 15
  ) return varchar2
  is
    l_token varchar2(32);
    l_token_hash varchar2(4000);
    l_expires_at timestamp with time zone;
    l_token_id number;
  begin
    l_token := generate_random_string(32);

    l_token_hash := rawtohex(dbms_crypto.hash(
      utl_raw.cast_to_raw(l_token)
      , dbms_crypto.hash_sh256
    ));

    l_expires_at := current_timestamp + interval '1' minute * p_expiry_minutes;

    insert into lib_token (user_id, token, action, expires_on, is_active)
    values (p_user_id, l_token_hash, p_token_type, l_expires_at, true)
    returning id into l_token_id;

    return l_token;
  exception
    when others then
      apex_debug.error('==> Error generating token: %s', sqlerrm);
      raise;
  end generate_token;

  /**
   * Manages token lifecycle
   */
  function manage_token(
    p_user_id in lib_users.id%type
    , p_token in varchar2
    , p_action in varchar2
  ) return number
  is
    l_token_id number;
    l_token_hash varchar2(4000);
  begin
    -- Hash the token for storage
    l_token_hash := rawtohex(dbms_crypto.hash(
      utl_raw.cast_to_raw(p_token)
      , dbms_crypto.hash_sh256
    ));

    insert into lib_token (user_id, token, action, expires_on, is_active)
    values (p_user_id, l_token_hash, p_action, current_timestamp + interval '15' minute, true)
    returning id into l_token_id;

    return l_token_id;
  exception
    when others then
      apex_debug.error('==> Error managing token: %s', sqlerrm);
      raise;
  end manage_token;

  /**
   * Validates a token
   */
  function validate_token(
    p_user_id in lib_users.id%type
    , p_token in varchar2
  ) return boolean
  is
    l_count number;
    l_token_hash varchar2(4000);
  begin
    l_token_hash := rawtohex(dbms_crypto.hash(
      utl_raw.cast_to_raw(p_token)
      , dbms_crypto.hash_sh256
    ));

    select count(*)
    into l_count
    from lib_token
    where user_id = p_user_id
    and token = l_token_hash
    and is_active = true
    and expires_on > current_timestamp;

    if l_count > 0 then
      update lib_token
      set is_active = false
        , used_at = current_timestamp
      where user_id = p_user_id
      and token = l_token_hash;

      return true;
    end if;

    return false;
  exception
    when others then
      apex_debug.error('==> Error validating token: %s', sqlerrm);
      return false;
  end validate_token;

  /**
   * Gets user ID from token
   */
  function get_user_from_token(
    p_token in varchar2
    , p_token_type in varchar2
  ) return number
  is
    l_user_id number;
    l_token_hash varchar2(4000);
  begin
    l_token_hash := rawtohex(dbms_crypto.hash(
      utl_raw.cast_to_raw(p_token)
      , dbms_crypto.hash_sh256
    ));

    select user_id
    into l_user_id
    from lib_token
    where token = l_token_hash
    and action = p_token_type
    and is_active = true
    and expires_on > current_timestamp;

    return l_user_id;
  exception
    when no_data_found then
      return null;
    when others then
      return null;
  end get_user_from_token;

  /**
   * Invalidates a token
   */
  procedure invalidate_token(p_token in varchar2)
  is
    l_token_hash varchar2(4000);
  begin
    l_token_hash := rawtohex(dbms_crypto.hash(
      utl_raw.cast_to_raw(p_token)
      , dbms_crypto.hash_sh256
    ));

    update lib_token
    set is_active = false
      , used_at = current_timestamp
    where token = l_token_hash;
  end invalidate_token;

  /**
   * Manages OTP lifecycle
   */
  function manage_otp(
    p_user_id in lib_users.id%type
    , p_otp in varchar2
  ) return number
  is
    l_otp_id number;
    l_otp_hash varchar2(4000);
  begin
    -- Hash the OTP for storage
    l_otp_hash := rawtohex(dbms_crypto.hash(
      utl_raw.cast_to_raw(p_otp)
      , dbms_crypto.hash_sh256
    ));

    insert into lib_token (user_id, token, action, expires_on, is_active)
    values (p_user_id, l_otp_hash, 'EMAIL_MFA', current_timestamp + interval '5' minute, true)
    returning id into l_otp_id;

    return l_otp_id;
  exception
    when others then
      apex_debug.error('==> Error managing OTP: %s', sqlerrm);
      raise;
  end manage_otp;

  /**
   * Terminates an OTP
   */
  procedure terminate_otp(p_otp_id in number)
  is
  begin
    update lib_token
    set is_active = false
      , used_at = current_timestamp
    where id = p_otp_id;
  end terminate_otp;

  /**
   * Saves a recovery code for a user
   */
  function save_recovery_code(
    p_user_id in lib_users.id%type
    , p_code in varchar2
  ) return number
  is
    l_code_id number;
    l_code_hash varchar2(4000);
  begin
    l_code_hash := lib_crypto_pkg.hash(p_code);

    insert into lib_recovery_codes (user_id, code, is_active, number_of_tries, creation_date)
    values (p_user_id, l_code_hash, true, 0, systimestamp)
    returning id into l_code_id;

    return l_code_id;
  exception
    when others then
      apex_debug.error('==> Error saving recovery code: %s', sqlerrm);
      raise;
  end save_recovery_code;

  /**
   * Validates a recovery code
   */
  function validate_recovery_code(
    p_user_id in lib_users.id%type
    , p_code in varchar2
  ) return boolean
  is
    l_found boolean := false;
  begin
    -- Argon2 hash includes salt, so we must verify each active code individually
    for r in (
      select id, code from lib_recovery_codes
      where user_id = p_user_id and is_active = true and number_of_tries < 3
    ) loop
      if lib_crypto_pkg.verify(p_code, r.code) then
        update lib_recovery_codes
        set is_active = false, use_date = systimestamp
        where id = r.id;
        l_found := true;
        exit;
      end if;
    end loop;

    if not l_found then
      -- Increment tries on all active codes (brute force protection)
      update lib_recovery_codes
      set number_of_tries = number_of_tries + 1
      where user_id = p_user_id and is_active = true;
    end if;

    return l_found;
  exception
    when others then
      apex_debug.error('==> Error validating recovery code: %s', sqlerrm);
      return false;
  end validate_recovery_code;

  /**
   * Removes recovery codes for a user
   */
  procedure remove_recovery_codes(p_user_id in lib_users.id%type)
  is
  begin
    delete from lib_recovery_codes
    where user_id = p_user_id;
  end remove_recovery_codes;

  /**
   * Terminates a recovery code
   */
  procedure terminate_recovery_code(p_code_id in number)
  is
  begin
    update lib_recovery_codes
    set is_active = false
    where id = p_code_id;
  end terminate_recovery_code;

  /**
   * Sends token via email/SMS
   */
  procedure send_token_procedure(
    p_user_id in lib_users.id%type
    , p_token in varchar2
    , p_method in varchar2 default 'EMAIL'
  )
  is
    l_email varchar2(320);
    l_mail_id number;
  begin
    if p_method = 'EMAIL' then
      select email_address into l_email
      from lib_users
      where id = p_user_id;

      l_mail_id := lib_mail_pkg.send(
        p_to => l_email
        , p_from => 'noreply@system.com'
        , p_subject => 'Your Verification Code'
        , p_body => 'Your verification code is: ' || p_token
        , p_body_html => '<h2>Your Verification Code</h2><p>Your verification code is: <strong>' || p_token || '</strong></p>'
      );

      lib_mail_pkg.push_queue;
    end if;
  exception
    when others then
      apex_debug.error('==> Error sending token: %s', sqlerrm);
  end send_token_procedure;

  -- ===== High-level user-facing TOTP enrollment flow =====

  procedure start_enrollment(
    p_user_id in lib_users.id%type
    , p_issuer  in varchar2 default 'Nexus'
    , p_secret  out varchar2
    , p_uri     out varchar2
  )
  is
    l_email lib_users.email_address%type;
  begin
    select email_address into l_email from lib_users where id = p_user_id;
    p_secret := generate_secret(p_length => 16);
    p_uri := format_key_uri(
      p_label_accountname => l_email
      , p_label_issuer    => p_issuer
      , p_secret          => p_secret
      , p_issuer          => p_issuer
    );
  end start_enrollment;

  function complete_enrollment(
    p_user_id in lib_users.id%type
    , p_secret  in varchar2
    , p_otp     in varchar2
    , p_recovery_count in number default 8
  ) return varchar2
  is
    l_codes varchar2(4000);
    l_code  varchar2(20);
    l_dummy number;
  begin
    if validate_otp(p_secret => p_secret, p_otp => to_number(p_otp), p_skew => 90) = 0 then
      return null;
    end if;

    l_dummy := add_authenticator(p_user_id => p_user_id, p_secret => p_secret);
    enable_mfa_on_user(p_user_id);
    l_dummy := manage_mfa_auth_type_user(
      p_user_id    => p_user_id
      , p_auth_type => 'TOTP'
      , p_auth_order => 1
    );

    -- Replace any existing recovery codes
    remove_recovery_codes(p_user_id);
    for i in 1..p_recovery_count loop
      l_code := lib_util_pkg.generate_random_code(p_length => 10);
      l_dummy := save_recovery_code(p_user_id => p_user_id, p_code => l_code);
      l_codes := l_codes || case when l_codes is null then '' else ':' end || l_code;
    end loop;

    return l_codes;
  exception
    when others then
      apex_debug.error('==> complete_enrollment error: %s', sqlerrm);
      raise;
  end complete_enrollment;

  function disable_for_user(
    p_user_id in lib_users.id%type
    , p_otp     in varchar2
  ) return boolean
  is
    l_secret varchar2(4000);
  begin
    -- Need the active secret to validate the OTP.
    -- Fetch the encryption key in PL/SQL first; functions in private
    -- packages cannot be referenced from SQL contexts.
    declare
      l_key varchar2(64) := get_mfa_encryption_key;
      l_enc varchar2(4000);
    begin
      select secret into l_enc
      from lib_authenticator
      where user_id = p_user_id
        and rownum = 1;
      l_secret := lib_crypto_pkg.decrypt(l_enc, l_key);
    end;

    if validate_otp(p_secret => l_secret, p_otp => to_number(p_otp), p_skew => 90) = 0 then
      return false;
    end if;

    delete from lib_authenticator      where user_id = p_user_id;
    delete from lib_recovery_codes     where user_id = p_user_id;
    delete from lib_mfa_auth_types_user where user_id = p_user_id;
    disable_mfa_on_user(p_user_id);
    return true;
  exception
    when no_data_found then
      -- Already disabled — still clear flag and report success.
      disable_mfa_on_user(p_user_id);
      return true;
    when others then
      apex_debug.error('==> disable_for_user error: %s', sqlerrm);
      raise;
  end disable_for_user;

  function regenerate_recovery_codes(
    p_user_id in lib_users.id%type
    , p_otp     in varchar2
    , p_recovery_count in number default 8
  ) return varchar2
  is
    l_secret varchar2(4000);
    l_codes  varchar2(4000);
    l_code   varchar2(20);
    l_dummy  number;
  begin
    -- Fetch the encryption key in PL/SQL first; functions in private
    -- packages cannot be referenced from SQL contexts.
    declare
      l_key varchar2(64) := get_mfa_encryption_key;
      l_enc varchar2(4000);
    begin
      select secret into l_enc
      from lib_authenticator
      where user_id = p_user_id
        and rownum = 1;
      l_secret := lib_crypto_pkg.decrypt(l_enc, l_key);
    end;

    if validate_otp(p_secret => l_secret, p_otp => to_number(p_otp), p_skew => 90) = 0 then
      return null;
    end if;

    remove_recovery_codes(p_user_id);
    for i in 1..p_recovery_count loop
      l_code := lib_util_pkg.generate_random_code(p_length => 10);
      l_dummy := save_recovery_code(p_user_id => p_user_id, p_code => l_code);
      l_codes := l_codes || case when l_codes is null then '' else ':' end || l_code;
    end loop;
    return l_codes;
  end regenerate_recovery_codes;

  -- ===== Current-user wrappers =====

  procedure start_enrollment_current(
    p_issuer in varchar2 default 'Nexus'
    , p_secret  out varchar2
    , p_uri     out varchar2
  )
  is
  begin
    start_enrollment(
      p_user_id => lib_rbac_pkg.get_current_user_id
      , p_issuer  => p_issuer
      , p_secret  => p_secret
      , p_uri     => p_uri
    );
  end start_enrollment_current;

  function complete_enrollment_current(
    p_secret in varchar2
    , p_otp    in varchar2
    , p_recovery_count in number default 8
  ) return varchar2
  is
  begin
    return complete_enrollment(
      p_user_id        => lib_rbac_pkg.get_current_user_id
      , p_secret         => p_secret
      , p_otp            => p_otp
      , p_recovery_count => p_recovery_count
    );
  end complete_enrollment_current;

  function disable_for_current_user(
    p_otp in varchar2
  ) return boolean
  is
  begin
    return disable_for_user(
      p_user_id => lib_rbac_pkg.get_current_user_id
      , p_otp     => p_otp
    );
  end disable_for_current_user;

  function regenerate_recovery_codes_current(
    p_otp in varchar2
    , p_recovery_count in number default 8
  ) return varchar2
  is
  begin
    return regenerate_recovery_codes(
      p_user_id        => lib_rbac_pkg.get_current_user_id
      , p_otp            => p_otp
      , p_recovery_count => p_recovery_count
    );
  end regenerate_recovery_codes_current;

  -- ===== Email MFA =====

  procedure enable_email_mfa(
    p_user_id in lib_users.id%type
    , p_as_primary in boolean default null
  )
  is
    l_has_totp  number;
    l_has_email number;
    l_order     number;
    l_dummy     number;
  begin
    -- Check if already enabled
    select count(*) into l_has_email
    from lib_mfa_auth_types_user
    where user_id = p_user_id and auth_type = 'EMAIL' and is_enabled = true;

    if l_has_email > 0 then
      return; -- already enabled
    end if;

    -- Determine order: if p_as_primary is set, use it; otherwise auto
    select count(*) into l_has_totp
    from lib_mfa_auth_types_user
    where user_id = p_user_id and auth_type = 'TOTP' and is_enabled = true;

    if p_as_primary is not null then
      if p_as_primary then
        l_order := 1;
        -- Demote existing primary to secondary
        update lib_mfa_auth_types_user
        set auth_order = 2, updated_at = systimestamp
        where user_id = p_user_id and auth_order = 1 and is_enabled = true;
      else
        -- Can only be secondary if a primary exists
        if l_has_totp = 0 then
          raise_application_error(-20030, 'Cannot set secondary without a primary method');
        end if;
        l_order := 2;
      end if;
    else
      -- Auto: primary if nothing else, secondary otherwise
      l_order := case when l_has_totp > 0 then 2 else 1 end;
    end if;

    l_dummy := manage_mfa_auth_type_user(
      p_user_id   => p_user_id
      , p_auth_type => 'EMAIL'
      , p_auth_order => l_order
    );

    -- Ensure user is marked as MFA active
    enable_mfa_on_user(p_user_id);

    -- Generate recovery codes if none exist
    declare
      l_cnt number;
    begin
      select count(*) into l_cnt from lib_recovery_codes
      where user_id = p_user_id and is_active = true;
      if l_cnt = 0 then
        remove_recovery_codes(p_user_id);
        for i in 1..8 loop
          l_dummy := save_recovery_code(
            p_user_id => p_user_id
            , p_code => lib_util_pkg.generate_random_code(p_length => 10)
          );
        end loop;
      end if;
    end;
  end enable_email_mfa;

  procedure enable_email_mfa_current(
    p_as_primary in boolean default null
  ) is
  begin
    enable_email_mfa(lib_rbac_pkg.get_current_user_id, p_as_primary);
  end enable_email_mfa_current;

  procedure disable_email_mfa(
    p_user_id in lib_users.id%type
  )
  is
    l_was_primary number;
  begin
    -- Check if this was the primary method
    select nvl(max(case when auth_order = 1 then 1 else 0 end), 0)
    into l_was_primary
    from lib_mfa_auth_types_user
    where user_id = p_user_id and auth_type = 'EMAIL' and is_enabled = true;

    -- Remove email auth type
    delete from lib_mfa_auth_types_user
    where user_id = p_user_id and auth_type = 'EMAIL';

    -- If it was primary, promote secondary to primary
    if l_was_primary = 1 then
      update lib_mfa_auth_types_user
      set auth_order = 1, updated_at = systimestamp
      where user_id = p_user_id and auth_order = 2 and is_enabled = true
        and rownum = 1;
    end if;

    -- If no methods remain, disable MFA entirely
    declare
      l_cnt number;
    begin
      select count(*) into l_cnt from lib_mfa_auth_types_user
      where user_id = p_user_id and is_enabled = true;
      if l_cnt = 0 then
        disable_mfa_on_user(p_user_id);
      end if;
    end;
  end disable_email_mfa;

  procedure disable_email_mfa_current is
  begin
    disable_email_mfa(lib_rbac_pkg.get_current_user_id);
  end disable_email_mfa_current;

  function send_mfa_email_link(
    p_user_id in lib_users.id%type
    , p_apex_session_id in number
    , p_base_url in varchar2 default null
    , p_expiry_minutes in number default 10
  ) return varchar2
  is
    l_token      varchar2(200);
    l_short_code varchar2(6);
    l_email      lib_users.email_address%type;
    l_url        varchar2(4000);
    l_locale     varchar2(10);
  begin
    -- Invalidate any pending EMAIL_MFA tokens for this user
    update lib_token
    set is_active = false, used_at = systimestamp
    where user_id = p_user_id and action = 'EMAIL_MFA' and is_active = true;

    -- Generate new token
    l_token := generate_token(
      p_user_id       => p_user_id
      , p_token_type  => 'EMAIL_MFA'
      , p_expiry_minutes => p_expiry_minutes
    );

    -- Generate a 6-digit short code for manual entry
    l_short_code := lpad(to_char(trunc(dbms_random.value(100000, 999999))), 6, '0');

    -- Store the APEX session ID and short code
    update lib_token
    set apex_session_id = p_apex_session_id
      , short_code      = l_short_code
    where user_id = p_user_id
      -- lib_token stores the SHA-256 hash of the raw token (see generate_token)
      and token = rawtohex(dbms_crypto.hash(utl_raw.cast_to_raw(l_token), dbms_crypto.hash_sh256))
      and is_active = true;

    -- Get user email and locale
    select email_address, nvl(locale, 'hu') into l_email, l_locale
    from lib_users where id = p_user_id;

    -- Build verification URL for direct link
    l_url := nvl(p_base_url, apex_util.host_url('SCRIPT')) || 'f?p=' || v('APP_ID') || ':4:0::::P4_TOKEN:' || l_token;

    -- Send email via template system
    lib_email_pkg.send_system_email(
      p_system_key  => 'MFA_EMAIL'
      , p_recipient   => l_email
      , p_variables   => '{"token":"' || l_token || '","url":"' || l_url || '","short_code":"' || l_short_code || '","expiry_minutes":"' || to_char(p_expiry_minutes) || '"}'
      , p_locale      => l_locale
    );

    return l_token;
  end send_mfa_email_link;

  function verify_mfa_email_link(
    p_token in varchar2
  ) return number
  is
    l_user_id number;
    l_session_id number;
  begin
    -- Find valid token
    select user_id, apex_session_id into l_user_id, l_session_id
    from lib_token
    where token = rawtohex(dbms_crypto.hash(utl_raw.cast_to_raw(p_token), dbms_crypto.hash_sh256))
      and is_active = true
      and expires_on > systimestamp
      and action = 'EMAIL_MFA';

    -- Invalidate the token
    update lib_token
    set is_active = false, used_at = systimestamp
    where token = rawtohex(dbms_crypto.hash(utl_raw.cast_to_raw(p_token), dbms_crypto.hash_sh256));

    -- Mark session as MFA-verified
    mark_session_mfa_verified(l_session_id);

    return l_user_id;
  exception
    when no_data_found then
      return null;
  end verify_mfa_email_link;

  function verify_mfa_email_code(
    p_code in varchar2
  ) return number
  is
    l_user_id    number;
    l_session_id number;
  begin
    -- Find valid token by short code
    select user_id, apex_session_id into l_user_id, l_session_id
    from lib_token
    where short_code = p_code
      and is_active = true
      and expires_on > systimestamp
      and action = 'EMAIL_MFA';

    -- Increment try counter (optional hardening)
    update lib_token
    set number_of_tries = number_of_tries + 1
    where short_code = p_code
      and is_active = true
      and action = 'EMAIL_MFA';

    -- Invalidate the token on successful verification
    update lib_token
    set is_active = false, used_at = systimestamp
    where short_code = p_code;

    -- Mark session as MFA-verified
    mark_session_mfa_verified(l_session_id);

    return l_user_id;
  exception
    when no_data_found then
      return null;
  end verify_mfa_email_code;

  -- ===== MFA Method Priority =====

  function get_mfa_methods(
    p_user_id in lib_users.id%type
  ) return varchar2
  is
    l_json varchar2(4000);
  begin
    select '[' || listagg(
      '{"type":"' || auth_type || '","order":' || auth_order || ',"enabled":' ||
      case when is_enabled then 'true' else 'false' end || '}', ','
    ) within group (order by auth_order) || ']'
    into l_json
    from lib_mfa_auth_types_user
    where user_id = p_user_id;

    return nvl(l_json, '[]');
  exception
    when no_data_found then return '[]';
  end get_mfa_methods;

  function get_mfa_methods_current return varchar2
  is
  begin
    return get_mfa_methods(lib_rbac_pkg.get_current_user_id);
  end get_mfa_methods_current;

  procedure set_method_primary(
    p_user_id in lib_users.id%type
    , p_auth_type in varchar2
  )
  is
    l_cnt number;
  begin
    -- Verify the method is enabled
    select count(*) into l_cnt
    from lib_mfa_auth_types_user
    where user_id = p_user_id and auth_type = p_auth_type and is_enabled = true;

    if l_cnt = 0 then
      raise_application_error(-20031, 'Method ' || p_auth_type || ' is not enabled');
    end if;

    -- Demote current primary to secondary
    update lib_mfa_auth_types_user
    set auth_order = 2, updated_at = systimestamp
    where user_id = p_user_id and auth_order = 1 and auth_type != p_auth_type and is_enabled = true;

    -- Set the requested method as primary
    update lib_mfa_auth_types_user
    set auth_order = 1, updated_at = systimestamp
    where user_id = p_user_id and auth_type = p_auth_type;
  end set_method_primary;

  procedure set_method_primary_current(
    p_auth_type in varchar2
  ) is
  begin
    set_method_primary(lib_rbac_pkg.get_current_user_id, p_auth_type);
  end set_method_primary_current;

  -- ===== Recovery Code Helpers =====

  function get_active_recovery_count(
    p_user_id in lib_users.id%type
  ) return number
  is
    l_cnt number;
  begin
    select count(*) into l_cnt
    from lib_recovery_codes
    where user_id = p_user_id and is_active = true;
    return l_cnt;
  end get_active_recovery_count;

  function get_active_recovery_count_current return number
  is
  begin
    return get_active_recovery_count(lib_rbac_pkg.get_current_user_id);
  end get_active_recovery_count_current;

  function get_recovery_codes(
    p_user_id in lib_users.id%type
  ) return varchar2
  is
    l_codes varchar2(4000);
  begin
    select listagg(code, ':') within group (order by id)
    into l_codes
    from lib_recovery_codes
    where user_id = p_user_id and is_active = true;
    return l_codes;
  exception
    when no_data_found then return null;
  end get_recovery_codes;

  function get_recovery_codes_current return varchar2
  is
  begin
    return get_recovery_codes(lib_rbac_pkg.get_current_user_id);
  end get_recovery_codes_current;

  -- ===== Session MFA Verification =====

  procedure mark_session_mfa_verified(
    p_apex_session_id in number
  )
  is
  begin
    update lib_session
    set mfa_verified = true
    where apex_session_id = p_apex_session_id;
  end mark_session_mfa_verified;

  function is_session_mfa_verified(
    p_apex_session_id in number
  ) return boolean
  is
    l_verified boolean;
  begin
    select mfa_verified into l_verified
    from lib_session
    where apex_session_id = p_apex_session_id;
    return nvl(l_verified, false);
  exception
    when no_data_found then return false;
  end is_session_mfa_verified;

end lib_mfa_pkg;
/
