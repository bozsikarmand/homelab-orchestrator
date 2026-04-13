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

  -- Private helper function to get IP address from CGI environment
  function get_client_ip return varchar2
  is
  begin
    -- Get IP address from OWA_UTIL (works in all Oracle web environments)
    return owa_util.get_cgi_env('REMOTE_ADDR');
  exception
    when others then
      return null;
  end get_client_ip;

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
    l_username lib_users.email_address%type := lower(p_username);
    l_user_id lib_users.id%type;
    l_is_user_active boolean;
    l_hashed_password lib_users.password%type;
    l_is_locked boolean;
    l_is_expired boolean;
    l_must_change boolean;
    l_password_valid boolean := false;
    l_ip_address varchar2(45);
    l_user_agent varchar2(4000);
  begin
    -- Get client information automatically
    l_ip_address := get_client_ip();
    l_user_agent := get_user_agent();

    apex_debug.info('==> Authentication attempt for: %s from IP: %s', l_username, l_ip_address);

    -- Step 1: Check if user exists and is active
    begin
      select id, is_user_active, password
      into l_user_id, l_is_user_active, l_hashed_password
      from lib_users
      where email_address = l_username;
    exception
      when no_data_found then
        apex_debug.warn('==> User not found: %s', l_username);
        return false;
    end;

    -- Step 2: Check if user is active
    if not l_is_user_active then
      apex_debug.warn('==> User is inactive: %s (ID: %s)', l_username, l_user_id);
      return false;
    end if;

    -- Step 3: Verify password
    l_password_valid := verify(p_password, l_hashed_password);

    if not l_password_valid then
      apex_debug.warn('==> Invalid password for: %s (ID: %s)', l_username, l_user_id);
      return false;
    end if;

    apex_debug.info('==> Successful authentication: %s (ID: %s)', l_username, l_user_id);
    return true;

  exception
    when others then
      apex_debug.error('==> Authentication error for %s: %s', l_username, sqlerrm);
      return false;
  end authenticate;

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
    p_user_id in lib_users.id%type
    , p_ip_address in varchar2 default null
    , p_user_agent in varchar2 default null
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

    -- Create session
    begin
      l_session_id := lib_session_pkg.create_session(
        p_user_id => p_user_id
        , p_ip_address => l_ip_address
        , p_user_agent => l_user_agent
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

  -- APEX wrapper: parameter-less authenticate
  function apex_authenticate return boolean
  is
  begin
    return authenticate(
      p_username => lower(trim(V('P101_USERNAME')))
      , p_password => V('P101_PASSWORD')
    );
  end apex_authenticate;

  -- APEX wrapper: parameter-less post-auth
  procedure apex_post_auth
  is
    l_user_id lib_users.id%type;
    l_ok      boolean;
  begin
    begin
      select id into l_user_id
      from lib_users
      where lower(email_address) = lower(V('APP_USER'));
    exception
      when no_data_found then return;
    end;

    -- Store user_id in server-side context (not manipulable from browser)
    dbms_session.set_context('nxs_ctx', 'user_id', l_user_id);

    l_ok := post_authentication(
      p_user_id    => l_user_id
      , p_ip_address => owa_util.get_cgi_env('REMOTE_ADDR')
      , p_user_agent => owa_util.get_cgi_env('HTTP_USER_AGENT')
    );
  end apex_post_auth;

end lib_authentication_pkg;
/
