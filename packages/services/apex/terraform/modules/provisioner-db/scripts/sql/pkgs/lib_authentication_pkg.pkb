create or replace package body lib_authentication_pkg
as
  /**
   * Authentication Package Body for User Management
   * Provides comprehensive authentication with integrated security features
   *
   * Integrates with:
   * - lib_security_pkg for account lockout, session management, password history
   * - lib_crypto_pkg for password hashing
   * - lib_mfa_pkg for multi-factor authentication
   * - lib_session_pkg for session management
   *
   * @author Armand Bozsik
   * @created 2025
   */

  -- Private helper: resolves the real client IP, looking through the
  -- Cloudflare Tunnel + reverse-proxy chain before falling back to the
  -- TCP peer (which for CF-Tunnel deployments is ::1 / the ORDS localhost).
  -- Priority:
  --   1. CF-Connecting-IP        — set by the Cloudflare edge
  --   2. X-Forwarded-For (first) — leftmost IP = original client
  --   3. REMOTE_ADDR             — raw TCP peer (fallback)
  function get_client_ip return varchar2
  is
    -- ORDS exposes standard CGI vars (REMOTE_ADDR, HTTP_*) uppercase
    -- but custom forwarded-chain headers with their ORIGINAL lowercase
    -- names ('cf-connecting-ip', 'x-forwarded-for', ...). No HTTP_
    -- prefix is added for those. Empirically verified by dumping
    -- owa.cgi_var_name() on a live Cloudflare-Tunnel login.
  begin
    return coalesce(
             owa_util.get_cgi_env('cf-connecting-ip'),
             regexp_substr(owa_util.get_cgi_env('x-forwarded-for'),
                           '[^, ]+', 1, 1),
             owa_util.get_cgi_env('REMOTE_ADDR')
           );
  exception
    when others then
      return null;
  end get_client_ip;

  -- Resolve target APEX app ID for cross-app redirects.
  -- Phase 2 (multi-app): lib_config holds explicit values like
  --   AUTH_APP_ID=101, DASHBOARD_APP_ID=102, MFA_APP_ID=101
  -- Phase 1 (single-app): no lib_config rows → falls back to V('APP_ID')
  -- so all redirects stay within the current app.
  function get_target_app_id(p_config_key in varchar2) return varchar2
  is
    l_value lib_config.config_value%type;
  begin
    select config_value into l_value
      from lib_config
     where config_key = p_config_key;
    return coalesce(l_value, V('APP_ID'));
  exception
    when no_data_found then return V('APP_ID');
  end get_target_app_id;

  -- Private helper function to get user agent from CGI environment
  function get_user_agent return varchar2
  is
  begin
    return substr(owa_util.get_cgi_env('HTTP_USER_AGENT'), 1, 4000);
  exception
    when others then
      return null;
  end get_user_agent;

  /**
   * Hashes a password using the configured algorithm
   */
  function hash(
    p_password in varchar2
  ) return varchar2
  is
  begin
    return lib_crypto_pkg.hash(p_password);
  end hash;

  /**
   * Verifies a password against a hash
   */
  function verify(
    p_password in varchar2
    , p_hashed_password in varchar2
  ) return boolean
  is
  begin
    return lib_crypto_pkg.verify(p_password, p_hashed_password);
  end verify;

  /**
   * Authenticates a user with username and password
   */
  function authenticate(
    p_username in lib_users.email_address%type
    , p_password in lib_users.password%type
  ) return boolean
  is
    l_user_id lib_users.id%type;
  begin
    -- authenticate() is a thin wrapper kept for callers that only want
    -- a yes/no answer (legacy APEX auth scheme functions, simple checks).
    -- All real logic — including lib_event_pkg auditing — lives in
    -- authenticate_strict; we just translate ORA-201xx back into FALSE.
    l_user_id := authenticate_strict(p_username, p_password);
    return l_user_id is not null;
  exception
    when others then
      -- ORA-201xx are EXPECTED business outcomes for this wrapper.
      -- Anything else (DB outage, missing column, etc.) bubbles up.
      if SQLCODE between -20199 and -20100 then
        return false;
      end if;
      raise;
  end authenticate;

  /**
   * Strict variant — raises lib_errors_pkg.c_* codes per failure mode and
   * emits a structured AUTH event for every outcome (success and each
   * fail reason). On success returns lib_users.id.
   */
  function authenticate_strict(
    p_username in lib_users.email_address%type
    , p_password in lib_users.password%type
  ) return lib_users.id%type
  is
    l_username        lib_users.email_address%type := lower(p_username);
    l_user_id         lib_users.id%type;
    l_is_user_active  boolean;
    l_hashed_password lib_users.password%type;
    l_password_valid  boolean := false;
  begin
    -- 1. user exists?
    begin
      select id, is_user_active, password
        into l_user_id, l_is_user_active, l_hashed_password
        from lib_users
       where email_address = l_username;
    exception
      when no_data_found then
        lib_event_pkg.log_warn('AUTH', 'LOGIN_FAIL_USER',
          p_payload => lib_event_pkg.kv('email', l_username));
        lib_errors_pkg.raise(lib_errors_pkg.c_user_not_found, l_username);
    end;

    -- 2. account active?
    if not l_is_user_active then
      lib_event_pkg.log_warn('AUTH', 'LOGIN_FAIL_INACTIVE',
        p_user_id => l_user_id,
        p_payload => lib_event_pkg.kv('email', l_username));
      lib_errors_pkg.raise(lib_errors_pkg.c_account_inactive, l_username);
    end if;

    -- 3. password OK?
    l_password_valid := verify(p_password, l_hashed_password);
    if not l_password_valid then
      lib_event_pkg.log_warn('AUTH', 'LOGIN_FAIL_PASSWORD',
        p_user_id => l_user_id,
        p_payload => lib_event_pkg.kv('email', l_username));
      lib_errors_pkg.raise(lib_errors_pkg.c_password_invalid);
    end if;

    -- success
    lib_event_pkg.log_info('AUTH', 'LOGIN_SUCCESS',
      p_user_id => l_user_id,
      p_payload => lib_event_pkg.kv('email', l_username));
    return l_user_id;

  exception
    when others then
      -- Re-raise our own -201xx (already logged above). For unexpected
      -- failures, log + raise as internal error so the caller gets a
      -- predictable code instead of a leaking ORA stack.
      if SQLCODE between -20199 and -20100 then
        raise;
      end if;
      lib_event_pkg.log_error('AUTH', 'LOGIN_INTERNAL_ERROR',
        p_payload => lib_event_pkg.kv('email', l_username, 'sqlerrm', sqlerrm));
      lib_errors_pkg.raise(lib_errors_pkg.c_internal_error, 'authenticate');
  end authenticate_strict;

  /**
   * Authenticates a user with application code
   */
  function authentication_with_app_code(
    p_username in lib_users.email_address%type
    , p_app_code in lib_applications.code%type
  ) return boolean
  is
    l_username lib_users.email_address%type := lower(p_username);
    l_user_id lib_users.id%type;
    l_is_user_active boolean;
    l_app_exists number;
  begin
    apex_debug.info('==> App code authentication attempt: %s with code: %s', l_username, p_app_code);

    -- Step 1: Check if application code exists
    select count(*)
    into l_app_exists
    from lib_applications
    where code = p_app_code;

    if l_app_exists = 0 then
      apex_debug.warn('==> Application code not found: %s', p_app_code);
      return false;
    end if;

    -- Step 2: Check if user exists and is active
    begin
      select id, is_user_active
      into l_user_id, l_is_user_active
      from lib_users
      where email_address = l_username;
    exception
      when no_data_found then
        apex_debug.warn('==> User not found: %s', l_username);
        return false;
    end;

    -- Step 3: Check if user is active
    if not l_is_user_active then
      apex_debug.warn('==> User is inactive: %s', l_username);
      return false;
    end if;

    apex_debug.info('==> App code authentication successful: %s', l_username);
    return true;

  exception
    when others then
      apex_debug.error('==> App code authentication error: %s', sqlerrm);
      return false;
  end authentication_with_app_code;

  /**
   * Authenticates a user using email and MFA token
   */
  function authentication_with_email_token(
    p_username in lib_users.email_address%type
    , p_token in varchar2
  ) return boolean
  is
    l_username lib_users.email_address%type := lower(p_username);
    l_user_id lib_users.id%type;
    l_is_user_active boolean;
    l_token_valid boolean;
  begin
    apex_debug.info('==> MFA token authentication attempt: %s', l_username);

    -- Step 1: Check if user exists and is active
    begin
      select id, is_user_active
      into l_user_id, l_is_user_active
      from lib_users
      where email_address = l_username;
    exception
      when no_data_found then
        apex_debug.error('==> User not found: %s', l_username);
        return false;
    end;

    -- Step 2: Check if user is active
    if not l_is_user_active then
      apex_debug.error('==> User is not active: %s', l_username);
      return false;
    end if;

    -- Step 3: Validate the token
    l_token_valid := lib_mfa_pkg.validate_token(l_user_id, p_token);

    if l_token_valid then
      apex_debug.info('==> MFA token validated successfully: %s', l_username);
      return true;
    else
      apex_debug.error('==> MFA token validation failed: %s', l_username);
      return false;
    end if;

  exception
    when others then
      apex_debug.error('==> Error in authentication_with_email_token: %s', sqlerrm);
      return false;
  end authentication_with_email_token;

  /**
   * Authenticates a user using recovery code
   */
  function authentication_with_recovery_code(
    p_username in lib_users.email_address%type
    , p_recovery_code in varchar2
  ) return boolean
  is
    l_username lib_users.email_address%type := lower(p_username);
    l_user_id lib_users.id%type;
    l_is_user_active boolean;
    l_code_valid boolean;
  begin
    apex_debug.info('==> Recovery code authentication attempt: %s', l_username);

    -- Step 1: Check if user exists and is active
    begin
      select id, is_user_active
      into l_user_id, l_is_user_active
      from lib_users
      where email_address = l_username;
    exception
      when no_data_found then
        apex_debug.error('==> User not found: %s', l_username);
        return false;
    end;

    -- Step 2: Check if user is active
    if not l_is_user_active then
      apex_debug.error('==> User is not active: %s', l_username);
      return false;
    end if;

    -- Step 3: Validate the recovery code
    l_code_valid := lib_mfa_pkg.validate_recovery_code(l_user_id, p_recovery_code);

    if l_code_valid then
      apex_debug.info('==> Recovery code validated successfully: %s', l_username);
      return true;
    else
      apex_debug.error('==> Recovery code validation failed: %s', l_username);
      return false;
    end if;

  exception
    when others then
      apex_debug.error('==> Error in authentication_with_recovery_code: %s', sqlerrm);
      return false;
  end authentication_with_recovery_code;

  /**
   * Post-authentication processing
   */
  function post_authentication(
    p_user_id          in lib_users.id%type
    , p_ip_address       in varchar2 default null
    , p_user_agent       in varchar2 default null
    , p_apex_session_id  in number   default null
    , p_expires_at       in timestamp default null
    , p_mfa_verified     in boolean   default false
  ) return boolean
  is
    l_ip_address varchar2(45);
    l_user_agent varchar2(4000);
    l_session_id number;
  begin
    -- Get client information if not provided
    l_ip_address := coalesce(p_ip_address, get_client_ip());
    l_user_agent := coalesce(p_user_agent, get_user_agent());

    apex_debug.info('==> Post-authentication processing for user ID: %s', p_user_id);

    -- Create / refresh session row in lib_session (single source of truth
    -- for both APEX-binding and device data — see migrations 49-50).
    -- create_session is idempotent on apex_session_id when supplied.
    begin
      l_session_id := lib_session_pkg.create_session(
        p_user_id         => p_user_id
        , p_ip_address      => l_ip_address
        , p_user_agent      => l_user_agent
        , p_apex_session_id => p_apex_session_id
        , p_expires_at      => p_expires_at
        , p_mfa_verified    => p_mfa_verified
      );

      if l_session_id is null then
        apex_debug.error('==> Failed to create session for user ID: %s', p_user_id);
        return false;
      end if;

      apex_debug.info('==> Session created: %s for user ID: %s', l_session_id, p_user_id);
    exception
      when others then
        apex_debug.error('==> Error creating session: %s', sqlerrm);
        return false;
    end;

    return true;

  exception
    when others then
      apex_debug.error('==> Error in post_authentication: %s', sqlerrm);
      return false;
  end post_authentication;

  /**
   * Sets the authentication scheme for the current session
   */
  function set_authentication_scheme(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean
  is
    l_authenticated boolean;
    l_user_id number;
    l_post_auth_success boolean;
  begin
    apex_debug.info('==> Setting authentication scheme for: %s', p_username);

    -- Authenticate the user
    l_authenticated := authenticate(
      p_username => p_username
      , p_password => p_password
    );

    if not l_authenticated then
      apex_debug.warn('==> Authentication failed for: %s', p_username);
      return false;
    end if;

    -- Get user ID
    select id into l_user_id
    from lib_users
    where email_address = lower(p_username);

    -- Perform post-authentication tasks
    l_post_auth_success := post_authentication(p_user_id => l_user_id);

    if not l_post_auth_success then
      apex_debug.warn('==> Post-authentication failed for: %s', p_username);
      return false;
    end if;

    apex_debug.info('==> Authentication scheme set successfully for: %s', p_username);
    return true;

  exception
    when others then
      apex_debug.error('==> Error setting authentication scheme: %s', sqlerrm);
      return false;
  end set_authentication_scheme;

  /**
   * Updates password hash for a user
   */
  function update_hash(
    p_user_id in lib_users.id%type
    , p_new_password in varchar2
  ) return boolean
  is
    l_new_hash lib_users.password%type;
  begin
    apex_debug.info('==> Updating password hash for user ID: %s', p_user_id);

    -- Hash the new password
    l_new_hash := hash(p_new_password);

    -- Update the password
    update lib_users
    set password = l_new_hash
      , last_update_date = systimestamp
    where id = p_user_id;

    if sql%rowcount = 0 then
      apex_debug.error('==> User not found for hash update: %s', p_user_id);
      return false;
    end if;

    apex_debug.info('==> Password hash updated successfully for user ID: %s', p_user_id);
    return true;

  exception
    when others then
      apex_debug.error('==> Error updating password hash: %s', sqlerrm);
      raise;
  end update_hash;

  -- Check whether a user exists and is active (used by Page 1 of two-step login)
  function user_exists(
    p_email in lib_users.email_address%type
  ) return boolean
  is
    l_count number;
  begin
    select count(*) into l_count
    from lib_users
    where lower(email_address) = lower(trim(p_email))
      and is_user_active = 1
      and (account_locked_until is null or account_locked_until < systimestamp);
    return l_count > 0;
  end user_exists;

  -- CHECK_USER: stage-aware authentication.
  -- Once CHECK_USER becomes the active scheme (Stage 1 login), APEX keeps
  -- it active for the session — the Configuration Procedure runs only at
  -- session init. So we dispatch by APP_PAGE_ID inside the function:
  --   Page 1: email-only check (Stage 1)
  --   Page 2+: full email + password auth (Stage 2)
  function apex_check_user(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean
  is
  begin
    if V('APP_PAGE_ID') = '1' then
      return user_exists(p_username);
    end if;
    return authenticate(
      p_username => lower(trim(p_username))
      , p_password => p_password
    );
  end apex_check_user;

  -- STANDARD_LOGIN: full email + password authentication (Stage 2 / Page 2).
  function apex_authenticate(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean
  is
  begin
    return authenticate(
      p_username => lower(trim(p_username))
      , p_password => p_password
    );
  end apex_authenticate;

  -- Configuration Procedure: native APEX mechanism for per-page scheme
  -- dispatch. APEX passes the active scheme's configuration record and
  -- we rewrite authentication_name to the correct scheme for this page.
  procedure apex_configure_scheme(
    p_configuration in out nocopy apex_authentication.t_configuration
  )
  is
  begin
    -- Only the Auth app Page 1 uses CHECK_USER (email-only step).
    -- Everywhere else STANDARD_LOGIN is active.
    -- AUTH_APP_ID resolves to Phase 2 explicit (101) or Phase 1 current app.
    if V('APP_ID') = get_target_app_id('AUTH_APP_ID') and V('APP_PAGE_ID') = '1' then
      p_configuration.authentication_name := 'CHECK_USER';
    elsif V('APP_ID') = get_target_app_id('MFA_APP_ID') then
      -- Per-page MFA scheme dispatch. Each MFA method has its own page
      -- so the scheme is selected by page number, not by request.
      case V('APP_PAGE_ID')
        when '3' then p_configuration.authentication_name := 'LOGIN_WITH_TOTP';
        when '4' then p_configuration.authentication_name := 'LOGIN_WITH_EMAIL_TOKEN';
        when '5' then p_configuration.authentication_name := 'LOGIN_WITH_RECOVERY_CODE';
        else p_configuration.authentication_name := 'STANDARD_LOGIN';
      end case;
    else
      p_configuration.authentication_name := 'STANDARD_LOGIN';
    end if;
  end apex_configure_scheme;

  -- CHECK_USER post-auth, stage-aware:
  --   Page 1: redirect to Page 2 (password step), no nxs_ctx yet
  --   Page 2+: full auth complete — set nxs_ctx, track session
  procedure apex_post_check_user
  is
    l_user_id lib_users.id%type;
    l_ok      boolean;
  begin
    if V('APP_PAGE_ID') = '1' then
      apex_util.set_session_state(
        p_name   => 'FSP_AFTER_LOGIN_URL'
        , p_value  => 'f?p=' || get_target_app_id('AUTH_APP_ID') || ':2:' || V('APP_SESSION')
        , p_commit => true
      );
      return;
    end if;

    begin
      select id into l_user_id
      from lib_users
      where lower(email_address) = lower(V('APP_USER'));
    exception
      when no_data_found then return;
    end;

    -- Persist the "fully authenticated" state on the lib_session row keyed
    -- by V('APP_SESSION') — post_authentication() writes the row directly.
    l_ok := post_authentication(
      p_user_id         => l_user_id
      , p_ip_address      => get_client_ip()
      , p_user_agent      => owa_util.get_cgi_env('HTTP_USER_AGENT')
      , p_apex_session_id => V('APP_SESSION')
      , p_expires_at      => systimestamp + interval '12' hour
    );

    -- If the user picked a NON-default language on the login form,
    -- persist it as their preference now that we know who they are.
    -- We only act when the picked lang differs from the app's primary
    -- language, otherwise every login would overwrite a deliberate
    -- en-gb choice with the default.
    declare
      l_lang varchar2(20);
      l_primary varchar2(20);
      l_existing varchar2(20);
    begin
      l_lang := apex_util.get_session_lang;
      select application_primary_language into l_primary
      from apex_applications where application_id = V('APP_ID');

      if l_lang is not null and l_lang != l_primary then
        l_existing := apex_util.get_preference(
          p_preference => 'FSP_LANGUAGE_PREFERENCE'
          , p_user      => lower(V('APP_USER'))
        );
        if l_existing is null then
          apex_util.set_preference(
            p_preference => 'FSP_LANGUAGE_PREFERENCE'
            , p_value     => l_lang
            , p_user      => lower(V('APP_USER'))
          );
        end if;
      end if;
    exception
      when others then null;  -- best-effort, never block login
    end;

    -- Stage 2 complete — redirect to Dashboard.
    apex_util.set_session_state(
      p_name   => 'FSP_AFTER_LOGIN_URL'
      , p_value  => 'f?p=' || get_target_app_id('DASHBOARD_APP_ID') || ':10:' || V('APP_SESSION')
      , p_commit => true
    );
  end apex_post_check_user;

  -- Helper: resolve user ID from email
  function get_user_id_by_email(p_email in varchar2) return number
  is
    l_id number;
  begin
    select id into l_id from lib_users where lower(email_address) = lower(p_email);
    return l_id;
  exception when no_data_found then return null;
  end get_user_id_by_email;

  -- LOGIN_WITH_TOTP: verifies 6-digit TOTP code.
  function apex_verify_totp(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean
  is
    l_user_id number := get_user_id_by_email(p_username);
    l_secret  varchar2(4000);
    l_key     varchar2(64);
    l_enc     varchar2(4000);
  begin
    if l_user_id is null then return false; end if;
    if not regexp_like(p_password, '^[0-9]{6}$') then return false; end if;

    select secret into l_enc from lib_authenticator
    where user_id = l_user_id and rownum = 1;

    select config_value into l_key from lib_config
    where config_key = 'MFA_ENCRYPTION_KEY';

    l_secret := lib_crypto_pkg.decrypt(l_enc, l_key);

    return lib_mfa_pkg.validate_otp(
      p_secret => l_secret, p_otp => to_number(p_password), p_skew => 90
    ) = 1;
  exception
    when no_data_found then return false;
  end apex_verify_totp;

  -- LOGIN_WITH_EMAIL_TOKEN: verifies email MFA token or short code.
  function apex_verify_email_token(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean
  is
    l_user_id number;
  begin
    -- p_password contains either the long token (from direct link)
    -- or the 6-digit short code (typed manually on Page 4).
    if length(p_password) = 6 and regexp_like(p_password, '^\d{6}$') then
      l_user_id := lib_mfa_pkg.verify_mfa_email_code(p_password);
    else
      l_user_id := lib_mfa_pkg.verify_mfa_email_link(p_password);
    end if;
    return l_user_id is not null;
  end apex_verify_email_token;

  -- LOGIN_WITH_EMAIL_TOKEN direct link entry point (Page 4).
  -- Verifies the token, seeds lib_session as MFA-verified, then calls
  -- apex_authentication.post_login so the standard auth scheme skips
  -- credential checking and runs only post-auth / redirect.
  procedure apex_login_email_token(
    p_token in varchar2
  )
  is
    l_email   lib_users.email_address%type;
    l_user_id lib_users.id%type;
  begin
    select u.email_address, u.id into l_email, l_user_id
    from lib_token t
    join lib_users u on t.user_id = u.id
    where t.token = rawtohex(dbms_crypto.hash(utl_raw.cast_to_raw(p_token), dbms_crypto.hash_sh256))
      and t.is_active = true
      and t.expires_on > systimestamp
      and t.action = 'EMAIL_MFA';

    -- Seed the session row upfront as MFA-verified so that when
    -- apex_post_auth (STANDARD_LOGIN) runs after post_login it sees
    -- the session is already verified and redirects to the dashboard.
    if not post_authentication(
      p_user_id         => l_user_id
      , p_apex_session_id => V('APP_SESSION')
      , p_expires_at      => systimestamp + interval '12' hour
      , p_mfa_verified    => true
    ) then
      apex_util.redirect_url(apex_page.get_url(p_page => 4));
      return;
    end if;

    apex_authentication.post_login(
      p_username => l_email,
      p_password => p_token
    );
  exception
    when others then
      apex_util.redirect_url(apex_page.get_url(p_page => 4));
  end apex_login_email_token;

  -- LOGIN_WITH_RECOVERY_CODE: verifies recovery code.
  function apex_verify_recovery(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean
  is
    l_user_id number := get_user_id_by_email(p_username);
  begin
    if l_user_id is null then return false; end if;
    return lib_mfa_pkg.validate_recovery_code(
      p_user_id => l_user_id, p_code => p_password
    );
  end apex_verify_recovery;

  -- LOGIN_WITH_APP_CODE: companion app (future).
  function apex_verify_app_code(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean
  is
  begin
    -- Placeholder for future companion app authentication
    return false;
  end apex_verify_app_code;

  -- Shared MFA post-auth: mark session as MFA-verified, redirect to dashboard.
  procedure apex_post_mfa
  is
    l_user_id lib_users.id%type;
  begin
    -- Ensure a lib_session row exists for the current APEX session and
    -- mark it MFA-verified. The user lookup is kept for the rare bootstrap
    -- case where the row was not yet created (set_mfa_verified is a no-op
    -- in that case; create_session below seeds it).
    begin
      select id into l_user_id from lib_users
      where lower(email_address) = lower(V('APP_USER'));
    exception when no_data_found then return;
    end;

    declare
      l_existing number;
    begin
      select count(*) into l_existing
        from lib_session
       where apex_session_id = V('APP_SESSION');
      if l_existing = 0 then
        l_existing := lib_session_pkg.create_session(
          p_user_id         => l_user_id
          , p_ip_address      => get_client_ip()
          , p_user_agent      => owa_util.get_cgi_env('HTTP_USER_AGENT')
          , p_apex_session_id => V('APP_SESSION')
          , p_expires_at      => systimestamp + interval '12' hour
          , p_mfa_verified    => true
        );
      else
        lib_session_pkg.set_mfa_verified(p_apex_session_id => V('APP_SESSION'));
      end if;
    end;

    apex_util.set_session_state(
      p_name   => 'FSP_AFTER_LOGIN_URL'
      , p_value  => apex_page.get_url(
                       p_application => get_target_app_id('DASHBOARD_APP_ID')
                     , p_page        => 1
                     , p_session     => V('APP_SESSION')
                     )
      , p_commit => true
    );
  end apex_post_mfa;

  -- Return the APEX page number for the user's primary MFA method.
  function get_primary_mfa_page return number
  is
    l_page number;
  begin
    select case type
             when 'TOTP'     then 3
             when 'EMAIL'    then 4
             when 'RECOVERY' then 5
           end
    into l_page
    from json_table(
      lib_mfa_pkg.get_mfa_methods_current,
      '$[*]' columns (
        type    varchar2 path '$.type',
        "ORDER" number   path '$.order',
        enabled varchar2 path '$.enabled'
      )
    )
    where "ORDER" = 1 and enabled = 'true';

    return l_page;
  exception
    when no_data_found then return null;
  end get_primary_mfa_page;

  -- Return the APEX page number for the user's secondary MFA method.
  function get_secondary_mfa_page return number
  is
    l_page number;
  begin
    -- First try the secondary MFA method from JSON
    begin
      select case type
               when 'TOTP'     then 3
               when 'EMAIL'    then 4
               when 'RECOVERY' then 5
             end
      into l_page
      from json_table(
        lib_mfa_pkg.get_mfa_methods_current,
        '$[*]' columns (
          type    varchar2 path '$.type',
          "ORDER" number   path '$.order',
          enabled varchar2 path '$.enabled'
        )
      )
      where "ORDER" = 2 and enabled = 'true';

      return l_page;
    exception
      when no_data_found then
        -- If no secondary MFA method, check for recovery codes
        if lib_mfa_pkg.get_active_recovery_count_current > 0 then
          return 5;
        end if;
        return null;
    end;
  end get_secondary_mfa_page;

  -- STANDARD_LOGIN post-auth: fully authenticated.
  -- Persists the session in lib_session (the source of truth for
  -- apex_verify_session). If the user has MFA enabled and not yet verified,
  -- redirects to the primary MFA challenge page; otherwise to the dashboard.
  procedure apex_post_auth
  is
    l_user_id    lib_users.id%type;
    l_mfa_active boolean;
    l_ok         boolean;
    l_mfa_verified boolean := false;
  begin
    begin
      select id, is_mfa_active into l_user_id, l_mfa_active
      from lib_users
      where lower(email_address) = lower(V('APP_USER'));
    exception
      when no_data_found then return;
    end;

    -- Preserve existing MFA verified state (e.g. set by apex_login_email_token
    -- before post_login triggers this routine).
    begin
      select mfa_verified into l_mfa_verified
      from lib_session
      where apex_session_id = V('APP_SESSION');
    exception when no_data_found then null;
    end;

    -- post_authentication writes to lib_session (used by apex_verify_session
    -- on Apps 102+).
    l_ok := post_authentication(
      p_user_id         => l_user_id
      , p_ip_address      => get_client_ip()
      , p_user_agent      => owa_util.get_cgi_env('HTTP_USER_AGENT')
      , p_apex_session_id => V('APP_SESSION')
      , p_expires_at      => systimestamp + interval '12' hour
      , p_mfa_verified    => l_mfa_verified
    );

    -- Fill browser_name / os_name from the request's User-Agent header.
    -- Server-side parse (no JS on the login page) — Page SSP on 9999 is 'C',
    -- so JS can't set hidden items without tripping session-state protection.
    declare
      l_ua      varchar2(4000) := owa_util.get_cgi_env('HTTP_USER_AGENT');
      l_browser varchar2(100);
      l_os      varchar2(100);
    begin
      l_browser := case
        when l_ua like '%Firefox%' then 'Firefox'
        when l_ua like '%Edg/%'    then 'Edge'
        when l_ua like '%OPR/%'    then 'Opera'
        when l_ua like '%Chrome%'  then 'Chrome'
        when l_ua like '%Safari%'  then 'Safari'
      end;
      l_os := case
        when l_ua like '%Windows%' then 'Windows'
        when l_ua like '%Mac OS%'  then 'macOS'
        when l_ua like '%Android%' then 'Android'
        when l_ua like '%iPhone%' or l_ua like '%iPad%' then 'iOS'
        when l_ua like '%Linux%'   then 'Linux'
      end;
      if l_browser is not null or l_os is not null then
        update lib_session
           set browser_name = coalesce(l_browser, browser_name)
             , os_name      = coalesce(l_os, os_name)
         where apex_session_id = V('APP_SESSION');
        commit;
      end if;
    end;

    -- If MFA is enabled and session not yet verified → primary MFA challenge page.
    -- Otherwise → Dashboard.
    IF l_mfa_active AND NOT lib_mfa_pkg.is_session_mfa_verified(V('APP_SESSION')) THEN
      apex_util.set_session_state(
        p_name   => 'FSP_AFTER_LOGIN_URL'
        , p_value  => 'f?p=' || get_target_app_id('MFA_APP_ID') || ':' || get_primary_mfa_page || ':' || V('APP_SESSION')
        , p_commit => true
      );
    ELSE
      apex_util.set_session_state(
        p_name   => 'FSP_AFTER_LOGIN_URL'
        , p_value  => 'f?p=' || get_target_app_id('DASHBOARD_APP_ID') || ':10:' || V('APP_SESSION')
        , p_commit => true
      );
    END IF;
  end apex_post_auth;

  -- Verify Function — runs on every page request to check session validity.
  -- Returns TRUE if:
  --   - fully authenticated (row exists in lib_session — Stage 2 done), OR
  --   - on the Auth app (101) with Stage 1 complete (APP_USER != nobody)
  --     so user can proceed to Page 2/3 for password/MFA entry.
  -- NOTE: MFA check is NOT done here — it's handled by an Application Process
  -- on Apps 102-105 (verify functions must not redirect, only return TRUE/FALSE).
  function apex_verify_session return boolean
  is
    l_count number;
  begin
    select count(*) into l_count
    from lib_session
    where apex_session_id = V('APP_SESSION')
      and is_active       = true
      and (expires_at is null or expires_at > systimestamp);

    if l_count > 0 then
      return true;
    end if;

    -- Phase 2 (multi-app): allow if user has started the login flow
    -- on the Auth app Pages 1-3 before full session is created.
    -- Phase 1 (single-app): login is single-page (Page 9999), so
    -- lib_session is created immediately — no intermediate stage.
    if get_target_app_id('AUTH_APP_ID') != V('APP_ID')
       and V('APP_USER') is not null
       and lower(V('APP_USER')) != 'nobody' then
      return true;
    end if;

    return false;
  end apex_verify_session;

  procedure apex_logout
  is
  begin
    update lib_session
       set end_time   = systimestamp
         , expires_at = systimestamp
         , is_active  = false
     where apex_session_id = nv('APP_SESSION')
       and is_active       = true;
    commit;
  exception
    when others then
      apex_debug.error('==> lib_authentication_pkg.apex_logout error: %s', sqlerrm);
      -- Intentionally swallow: logout must not fail from cleanup errors.
  end apex_logout;

end lib_authentication_pkg;
/
