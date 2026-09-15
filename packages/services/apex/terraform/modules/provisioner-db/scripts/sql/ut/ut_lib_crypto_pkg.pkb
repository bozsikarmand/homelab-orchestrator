create or replace package body ut_lib_crypto_pkg
as

  procedure encrypt_decrypt_roundtrip
  is
    l_encrypted varchar2(4000);
    l_decrypted varchar2(4000);
  begin
    l_encrypted := lib_crypto_pkg.encrypt(p_data => 'secret payload', p_key => 'my-key');
    ut.expect(l_encrypted).to_be_not_null();
    -- base64-ish output, different from the plaintext
    ut.expect(l_encrypted).not_to_equal('secret payload');

    l_decrypted := lib_crypto_pkg.decrypt(p_encrypted_data => l_encrypted, p_key => 'my-key');
    ut.expect(l_decrypted).to_equal('secret payload');
  end encrypt_decrypt_roundtrip;

  procedure encrypt_decrypt_unicode
  is
    l_payload constant varchar2(4000) := 'Árvíztűrő tükörfúrógép — 日本語 ✓';
    l_encrypted varchar2(4000);
  begin
    l_encrypted := lib_crypto_pkg.encrypt(p_data => l_payload, p_key => 'ké Kulcs');
    ut.expect(lib_crypto_pkg.decrypt(p_encrypted_data => l_encrypted, p_key => 'ké Kulcs'))
      .to_equal(l_payload);
  end encrypt_decrypt_unicode;

  procedure decrypt_wrong_key_fails
  is
    l_encrypted varchar2(4000);
    l_thrown boolean := false;
    l_dummy varchar2(4000);
  begin
    l_encrypted := lib_crypto_pkg.encrypt(p_data => 'payload', p_key => 'right-key');
    begin
      l_dummy := lib_crypto_pkg.decrypt(p_encrypted_data => l_encrypted, p_key => 'wrong-key');
    exception
      when others then
        l_thrown := true;
    end;
    ut.expect(l_thrown).to_be_true();
  end decrypt_wrong_key_fails;

  procedure decrypt_tampered_fails
  is
    l_encrypted varchar2(4000);
    l_tampered varchar2(4000);
    l_thrown boolean := false;
    l_dummy varchar2(4000);
  begin
    l_encrypted := lib_crypto_pkg.encrypt(p_data => 'payload', p_key => 'key');
    -- flip one character near the middle (ciphertext region)
    l_tampered := substr(l_encrypted, 1, 30)
      || case substr(l_encrypted, 31, 1) when 'A' then 'B' else 'A' end
      || substr(l_encrypted, 32);
    begin
      l_dummy := lib_crypto_pkg.decrypt(p_encrypted_data => l_tampered, p_key => 'key');
    exception
      when others then
        l_thrown := true;
    end;
    ut.expect(l_thrown).to_be_true();
  end decrypt_tampered_fails;

  procedure encrypt_uses_random_iv
  is
    l_first varchar2(4000);
    l_second varchar2(4000);
  begin
    l_first := lib_crypto_pkg.encrypt(p_data => 'same input', p_key => 'key');
    l_second := lib_crypto_pkg.encrypt(p_data => 'same input', p_key => 'key');
    ut.expect(l_first).not_to_equal(l_second);
  end encrypt_uses_random_iv;

  procedure mac_deterministic
  is
    l_src constant raw(32) := hextoraw('00112233445566778899aabbccddeeff');
    l_key constant raw(32) := hextoraw('ffeeddccbbaa99887766554433221100');
    l_mac1 raw(32767);
    l_mac2 raw(32767);
    l_other raw(32767);
  begin
    l_mac1 := lib_crypto_pkg.mac(p_src => l_src, p_typ => dbms_crypto.hmac_sh256, p_key => l_key);
    l_mac2 := lib_crypto_pkg.mac(p_src => l_src, p_typ => dbms_crypto.hmac_sh256, p_key => l_key);
    ut.expect(l_mac1).to_equal(l_mac2);

    l_other := lib_crypto_pkg.mac(p_src => l_src, p_typ => dbms_crypto.hmac_sh256, p_key => hextoraw('00'));
    ut.expect(l_other).not_to_equal(l_mac1);
  end mac_deterministic;

  procedure hash_verify_roundtrip
  is
    l_hash varchar2(4000);
  begin
    l_hash := lib_crypto_pkg.hash(p_password => 'correct horse battery staple');
    ut.expect(l_hash).to_be_not_null();
    ut.expect(lib_crypto_pkg.verify(p_password => 'correct horse battery staple', p_hashed_password => l_hash))
      .to_be_true();
  end hash_verify_roundtrip;

  procedure verify_wrong_password
  is
    l_hash varchar2(4000);
  begin
    l_hash := lib_crypto_pkg.hash(p_password => 'right');
    ut.expect(lib_crypto_pkg.verify(p_password => 'wrong', p_hashed_password => l_hash))
      .to_be_false();
  end verify_wrong_password;

end ut_lib_crypto_pkg;
/
