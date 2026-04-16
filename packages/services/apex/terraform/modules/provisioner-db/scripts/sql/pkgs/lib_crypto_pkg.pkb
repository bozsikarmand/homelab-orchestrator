create or replace package body lib_crypto_pkg
as
  /**
   * Cryptography Package Body
   * Implements secure hashing, encryption, and decryption
   *
   * @author System
   * @created 2025
   */

  /**
   * Hashes a password using Argon2 (Java implementation)
   */
  function hash(
    p_password in varchar2
  ) return varchar2
  as language java name 'lib_crypto.hash(java.lang.String) return java.lang.String';

  /**
   * Verifies a password against a hash (Java implementation)
   */
  function verify(
    p_password in varchar2
    , p_hashed_password in varchar2
  ) return boolean
  as language java name 'lib_crypto.verify(java.lang.String, java.lang.String) return boolean';

  /**
   * Encrypts data using AES-256-GCM
   * Uses DBMS_CRYPTO with Galois/Counter Mode for authenticated encryption
   * GCM provides both confidentiality and authenticity (AEAD)
   */
  function encrypt(
    p_data in varchar2
    , p_key in varchar2
  ) return varchar2
  is
    l_encrypted raw(32767);
    l_key_raw raw(32);
    l_data_raw raw(32767);
    l_iv raw(12);
    l_tag raw(16);
    l_result raw(32767);
  begin
    l_data_raw := utl_raw.cast_to_raw(p_data);

    l_key_raw := dbms_crypto.hash(
      src => utl_raw.cast_to_raw(p_key)
      , typ => dbms_crypto.hash_sh256
    );

    l_iv := dbms_crypto.randombytes(12);

    -- AES-256-GCM: Oracle 23ai+ requires the tag OUT parameter
    l_encrypted := dbms_crypto.encrypt(
      src => l_data_raw
      , typ => dbms_crypto.encrypt_aes256 + dbms_crypto.chain_gcm + dbms_crypto.pad_none
      , key => l_key_raw
      , iv => l_iv
      , tag => l_tag
    );

    -- Format: [IV 12B][TAG 16B][Ciphertext]
    l_result := utl_raw.concat(l_iv, l_tag, l_encrypted);

    return utl_raw.cast_to_varchar2(utl_encode.base64_encode(l_result));

  exception
    when others then
      apex_debug.error('==> Error encrypting data: %s', sqlerrm);
      raise_application_error(-20001, 'Encryption failed: ' || sqlerrm);
  end encrypt;

  /**
   * Decrypts data using AES-256-GCM
   * Decrypts and authenticates data encrypted with the encrypt function
   * Will fail if data has been tampered with (authentication check)
   */
  function decrypt(
    p_encrypted_data in varchar2
    , p_key in varchar2
  ) return varchar2
  is
    l_decrypted raw(32767);
    l_key_raw raw(32);
    l_encrypted_raw raw(32767);
    l_iv raw(12);
    l_tag raw(16);
    l_ciphertext raw(32767);
  begin
    l_encrypted_raw := utl_encode.base64_decode(utl_raw.cast_to_raw(p_encrypted_data));

    -- Format: [IV 12B][TAG 16B][Ciphertext]
    l_iv := utl_raw.substr(l_encrypted_raw, 1, 12);
    l_tag := utl_raw.substr(l_encrypted_raw, 13, 16);
    l_ciphertext := utl_raw.substr(l_encrypted_raw, 29);

    l_key_raw := dbms_crypto.hash(
      src => utl_raw.cast_to_raw(p_key)
      , typ => dbms_crypto.hash_sh256
    );

    -- AES-256-GCM: Oracle 23ai+ requires the tag IN parameter
    l_decrypted := dbms_crypto.decrypt(
      src => l_ciphertext
      , typ => dbms_crypto.encrypt_aes256 + dbms_crypto.chain_gcm + dbms_crypto.pad_none
      , key => l_key_raw
      , iv => l_iv
      , tag => l_tag
    );

    return utl_raw.cast_to_varchar2(l_decrypted);

  exception
    when others then
      apex_debug.error('==> Error decrypting data: %s', sqlerrm);
      raise_application_error(-20002, 'Decryption failed (data may be corrupted or tampered): ' || sqlerrm);
  end decrypt;

  /**
   * Compute HMAC (Hash-based Message Authentication Code)
   * Direct wrapper for DBMS_CRYPTO.MAC
   * Used for TOTP and message authentication
   */
  function mac(
    p_src in raw
    , p_typ in pls_integer
    , p_key in raw
  ) return raw
  is
  begin
    return dbms_crypto.mac(
      src => p_src
      , typ => p_typ
      , key => p_key
    );
  exception
    when others then
      apex_debug.error('==> Error computing HMAC: %s', sqlerrm);
      raise_application_error(-20003, 'HMAC computation failed: ' || sqlerrm);
  end mac;

end lib_crypto_pkg;
/
