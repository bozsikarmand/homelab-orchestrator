create or replace package ut_lib_password_generator_pkg
as
  -- %suite(LIB_PASSWORD_GENERATOR_PKG)
  -- %suitepath(lib)
  -- %displayname(Password generator)

  -- %test(Default call yields a 16-char password)
  procedure default_length;

  -- %test(Generated password contains only the requested charsets)
  procedure charset_filtering;

  -- %test(Numbers-only mode yields digits)
  procedure numbers_only;

  -- %test(Length below the minimum raises)
  procedure too_short_fails;

  -- %test(Length above the maximum raises)
  procedure too_long_fails;

  -- %test(All charsets disabled raises)
  procedure empty_charset_fails;

  -- %test(Consecutive generations differ)
  procedure generations_differ;

end ut_lib_password_generator_pkg;
/
