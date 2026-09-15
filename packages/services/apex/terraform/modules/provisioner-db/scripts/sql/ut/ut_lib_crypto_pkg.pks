create or replace package ut_lib_crypto_pkg
as
  -- %suite(LIB_CRYPTO_PKG)
  -- %suitepath(lib)
  -- %displayname(Cryptography package)

  -- %test(Encrypt/decrypt round-trip)
  procedure encrypt_decrypt_roundtrip;

  -- %test(Round-trip preserves unicode data)
  procedure encrypt_decrypt_unicode;

  -- %test(Decrypt with a different key fails)
  procedure decrypt_wrong_key_fails;

  -- %test(Tampered ciphertext fails authentication)
  procedure decrypt_tampered_fails;

  -- %test(Ciphertext differs across encryptions (random IV))
  procedure encrypt_uses_random_iv;

  -- %test(MAC is deterministic and key-dependent)
  procedure mac_deterministic;

  -- %test(Argon2 hash/verify round-trip)
  procedure hash_verify_roundtrip;

  -- %test(Verify rejects a wrong password)
  procedure verify_wrong_password;

end ut_lib_crypto_pkg;
/
