create or replace package body ut_lib_util_pkg
as

  procedure uuid_format
  is
  begin
    ut.expect(lib_util_pkg.generate_uuid).to_match('^[0-9A-F]{32}$');
  end uuid_format;

  procedure random_code_default
  is
    l_code varchar2(100);
  begin
    l_code := lib_util_pkg.generate_random_code;
    ut.expect(length(l_code)).to_equal(10);
    -- default Crockford-safe alphabet: no 0/O/1/I/L
    ut.expect(l_code).to_match('^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]+$');
  end random_code_default;

  procedure random_code_custom_alphabet
  is
  begin
    ut.expect(lib_util_pkg.generate_random_code(p_length => 8, p_alphabet => 'ab'))
      .to_match('^[ab]{8}$');
  end random_code_custom_alphabet;

  procedure random_code_zero_length
  is
    l_thrown boolean := false;
    l_dummy varchar2(100);
  begin
    begin
      l_dummy := lib_util_pkg.generate_random_code(p_length => 0);
    exception
      when others then
        l_thrown := true;
    end;
    ut.expect(l_thrown).to_be_true();
  end random_code_zero_length;

  procedure random_code_short_alphabet
  is
    l_thrown boolean := false;
    l_dummy varchar2(100);
  begin
    begin
      l_dummy := lib_util_pkg.generate_random_code(p_length => 8, p_alphabet => 'x');
    exception
      when others then
        l_thrown := true;
    end;
    ut.expect(l_thrown).to_be_true();
  end random_code_short_alphabet;

  procedure clob_blob_roundtrip
  is
    l_clob clob := 'Árvíztűrő tükörfúrógép — round trip ✓';
    l_blob blob;
    l_back clob;
  begin
    l_blob := lib_util_pkg.clob_to_blob(p_clob => l_clob);
    ut.expect(l_blob).to_be_not_null();
    l_back := lib_util_pkg.blob_to_clob(p_blob => l_blob);
    ut.expect(l_back).to_equal(l_clob);
  end clob_blob_roundtrip;

  procedure file_to_blob_passthrough
  is
    l_src blob := utl_raw.cast_to_raw('file-bytes');
    l_out blob;
  begin
    l_out := lib_util_pkg.file_to_blob(p_file_content => l_src);
    ut.expect(utl_raw.cast_to_varchar2(l_out)).to_equal('file-bytes');
  end file_to_blob_passthrough;

end ut_lib_util_pkg;
/
