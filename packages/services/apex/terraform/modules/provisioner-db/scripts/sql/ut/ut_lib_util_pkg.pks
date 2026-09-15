create or replace package ut_lib_util_pkg
as
  -- %suite(LIB_UTIL_PKG)
  -- %suitepath(lib)
  -- %displayname(Utility package)

  -- %test(generate_uuid returns a 32-char hex value)
  procedure uuid_format;

  -- %test(generate_random_code honours the default length and alphabet)
  procedure random_code_default;

  -- %test(generate_random_code honours a custom alphabet)
  procedure random_code_custom_alphabet;

  -- %test(generate_random_code rejects zero length)
  procedure random_code_zero_length;

  -- %test(generate_random_code rejects a 1-char alphabet)
  procedure random_code_short_alphabet;

  -- %test(CLOB -> BLOB -> CLOB round-trip)
  procedure clob_blob_roundtrip;

  -- %test(file_to_blob returns the input BLOB)
  procedure file_to_blob_passthrough;

end ut_lib_util_pkg;
/
