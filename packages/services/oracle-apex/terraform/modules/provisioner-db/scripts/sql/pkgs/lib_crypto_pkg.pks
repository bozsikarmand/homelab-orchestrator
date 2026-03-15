/**
 * Cryptography Package for Secure Operations
 * Provides hashing, encryption, and decryption functions
 *
 * References:
 * - Uses Java-based Argon2 for password hashing
 * - Implements AES-256-GCM for authenticated encryption/decryption
 *
 * @author System
 * @created 2025
 */
create or replace package lib_crypto_pkg
as

  /**
   * Hashes a password using Argon2
   * Secure password hashing with built-in salt
   *
   * @example
   * declare
   *   l_hash varchar2(4000);
   * begin
   *   l_hash := lib_crypto_pkg.hash(p_password => 'mypassword');
   * end;
   *
   * @param p_password varchar2 Plain text password to hash
   * @return varchar2 Hashed password with embedded salt
   */
  function hash(
    p_password in varchar2
  ) return varchar2;

  /**
   * Verifies a password against a hash
   * Validates password using Argon2 verification
   *
   * @example
   * if lib_crypto_pkg.verify(
   *   p_password => 'mypassword'
   *   , p_hashed_password => l_stored_hash
   * ) then
   *   dbms_output.put_line('Password is valid');
   * end if;
   *
   * @param p_password varchar2 Plain text password to verify
   * @param p_hashed_password varchar2 Hashed password to compare against
   * @return boolean TRUE if password matches, FALSE otherwise
   */
  function verify(
    p_password in varchar2
    , p_hashed_password in varchar2
  ) return boolean;

  /**
   * Encrypts data using AES-256-GCM
   * Authenticated encryption with associated data (AEAD)
   * Provides both confidentiality and authenticity
   *
   * @example
   * declare
   *   l_encrypted varchar2(4000);
   * begin
   *   l_encrypted := lib_crypto_pkg.encrypt(
   *     p_data => 'sensitive data'
   *     , p_key => 'encryption_key_here'
   *   );
   * end;
   *
   * @param p_data varchar2 Plain text data to encrypt
   * @param p_key varchar2 Encryption key (will be hashed to 256-bit)
   * @return varchar2 Encrypted data with IV (Base64 encoded)
   */
  function encrypt(
    p_data in varchar2
    , p_key in varchar2
  ) return varchar2;

  /**
   * Decrypts data using AES-256-GCM
   * Decrypts and authenticates data encrypted with the encrypt function
   * Fails if data has been tampered with
   *
   * @example
   * declare
   *   l_decrypted varchar2(4000);
   * begin
   *   l_decrypted := lib_crypto_pkg.decrypt(
   *     p_encrypted_data => l_encrypted
   *     , p_key => 'encryption_key_here'
   *   );
   * end;
   *
   * @param p_encrypted_data varchar2 Encrypted data with IV (Base64 encoded)
   * @param p_key varchar2 Encryption key (same as used for encryption)
   * @return varchar2 Decrypted plain text data
   */
  function decrypt(
    p_encrypted_data in varchar2
    , p_key in varchar2
  ) return varchar2;

  -- HMAC algorithm constants (for TOTP and HMAC operations)
  gc_hmac_sh1 constant pls_integer := dbms_crypto.hmac_sh1;
  gc_hmac_sh256 constant pls_integer := dbms_crypto.hmac_sh256;
  gc_hmac_sh384 constant pls_integer := dbms_crypto.hmac_sh384;
  gc_hmac_sh512 constant pls_integer := dbms_crypto.hmac_sh512;

  /**
   * Compute HMAC (Hash-based Message Authentication Code)
   * Used for TOTP and message authentication
   *
   * @example
   * declare
   *   l_hmac raw(100);
   * begin
   *   l_hmac := lib_crypto_pkg.mac(
   *     p_src => utl_raw.cast_to_raw('message')
   *     , p_typ => lib_crypto_pkg.gc_hmac_sh1
   *     , p_key => utl_raw.cast_to_raw('secret_key')
   *   );
   * end;
   *
   * @param p_src raw Source data
   * @param p_typ pls_integer HMAC algorithm type (use gc_hmac_* constants)
   * @param p_key raw Secret key
   * @return raw HMAC value
   */
  function mac(
    p_src in raw
    , p_typ in pls_integer
    , p_key in raw
  ) return raw;

end lib_crypto_pkg;
/
