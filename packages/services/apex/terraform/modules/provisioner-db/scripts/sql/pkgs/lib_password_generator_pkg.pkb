create or replace package body lib_password_generator_pkg
as
  /**
   * Password Generator Package Body
   * Uses cryptographically secure random number generation
   *
   * @author System
   * @created 2025
   */

  -- Constants for validation
  gc_min_length constant number := 8;
  gc_max_length constant number := 128;

  /**
   * Generates a secure random password using DBMS_CRYPTO
   */
  function generate(
    p_length in number default 16
    , p_include_uppercase in boolean default true
    , p_include_lowercase in boolean default true
    , p_include_numbers in boolean default true
    , p_include_special in boolean default true
  ) return varchar2
  is
    l_charset varchar2(100) := '';
    l_uppercase varchar2(26) := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    l_lowercase varchar2(26) := 'abcdefghijklmnopqrstuvwxyz';
    l_numbers varchar2(10) := '0123456789';
    l_special varchar2(32) := '!@#$%^&*()_+-=[]{}|;:,.<>?';
    l_password varchar2(4000);
    l_random_bytes raw(256);
    l_byte_val number;
    l_charset_len number;
    l_actual_length number;
  begin
    -- Input validation
    if p_length is null or p_length < gc_min_length or p_length > gc_max_length then
      raise_application_error(-20001, 'Password length must be between ' || gc_min_length || ' and ' || gc_max_length);
    end if;

    apex_debug.info('==> Generating password of length: %s', p_length);

    -- Build character set based on parameters
    if p_include_uppercase then
      l_charset := l_charset || l_uppercase;
    end if;

    if p_include_lowercase then
      l_charset := l_charset || l_lowercase;
    end if;

    if p_include_numbers then
      l_charset := l_charset || l_numbers;
    end if;

    if p_include_special then
      l_charset := l_charset || l_special;
    end if;

    -- Validate charset is not empty
    if length(l_charset) = 0 then
      raise_application_error(-20002, 'At least one character type must be included');
    end if;

    l_charset_len := length(l_charset);
    l_actual_length := least(p_length, gc_max_length);

    -- Generate cryptographically secure random bytes
    l_random_bytes := dbms_crypto.randombytes(l_actual_length);

    -- Build password from random bytes
    l_password := '';
    for i in 1..l_actual_length loop
      l_byte_val := to_number(rawtohex(utl_raw.substr(l_random_bytes, i, 1)), 'XX');
      l_password := l_password || substr(l_charset, mod(l_byte_val, l_charset_len) + 1, 1);
    end loop;

    apex_debug.info('==> Password generated successfully');

    return l_password;

  exception
    when others then
      apex_debug.error('==> Error generating password: %s', sqlerrm);
      raise;
  end generate;

end lib_password_generator_pkg;
/
