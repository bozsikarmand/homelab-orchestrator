create or replace package body ut_lib_password_generator_pkg
as

  procedure default_length
  is
  begin
    ut.expect(length(lib_password_generator_pkg.generate)).to_equal(16);
  end default_length;

  procedure charset_filtering
  is
    l_password varchar2(4000);
  begin
    -- lowercase + numbers only
    l_password := lib_password_generator_pkg.generate(
      p_length => 64
      , p_include_uppercase => false
      , p_include_lowercase => true
      , p_include_numbers => true
      , p_include_special => false
    );
    ut.expect(length(l_password)).to_equal(64);
    ut.expect(l_password).to_match('^[a-z0-9]+$');
  end charset_filtering;

  procedure numbers_only
  is
  begin
    ut.expect(
      lib_password_generator_pkg.generate(
        p_length => 32
        , p_include_uppercase => false
        , p_include_lowercase => false
        , p_include_numbers => true
        , p_include_special => false
      )
    ).to_match('^[0-9]+$');
  end numbers_only;

  procedure too_short_fails
  is
    l_thrown boolean := false;
    l_dummy varchar2(4000);
  begin
    begin
      l_dummy := lib_password_generator_pkg.generate(p_length => 7);
    exception
      when others then
        l_thrown := true;
    end;
    ut.expect(l_thrown).to_be_true();
  end too_short_fails;

  procedure too_long_fails
  is
    l_thrown boolean := false;
    l_dummy varchar2(4000);
  begin
    begin
      l_dummy := lib_password_generator_pkg.generate(p_length => 129);
    exception
      when others then
        l_thrown := true;
    end;
    ut.expect(l_thrown).to_be_true();
  end too_long_fails;

  procedure empty_charset_fails
  is
    l_thrown boolean := false;
    l_dummy varchar2(4000);
  begin
    begin
      l_dummy := lib_password_generator_pkg.generate(
        p_length => 16
        , p_include_uppercase => false
        , p_include_lowercase => false
        , p_include_numbers => false
        , p_include_special => false
      );
    exception
      when others then
        l_thrown := true;
    end;
    ut.expect(l_thrown).to_be_true();
  end empty_charset_fails;

  procedure generations_differ
  is
  begin
    ut.expect(lib_password_generator_pkg.generate(p_length => 24))
      .not_to_equal(lib_password_generator_pkg.generate(p_length => 24));
  end generations_differ;

end ut_lib_password_generator_pkg;
/
