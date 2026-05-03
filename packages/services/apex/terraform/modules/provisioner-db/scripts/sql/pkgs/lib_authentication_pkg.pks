/**
 * Authentication Package for User Management
 * Provides comprehensive authentication functions with enhanced security features
 *
 * References:
 * - Integrates with lib_security_pkg for account lockout, session management
 * - Integrates with lib_crypto_pkg for password hashing
 * - Integrates with lib_mfa_pkg for multi-factor authentication
 *
 * @author Armand Bozsik
 * @created 2025
 */
create or replace package lib_authentication_pkg
as

  /**
   * Authenticates a user with username and password
   * Handles account lockout, login tracking, and password expiry
   *
   * @example
   * if lib_authentication_pkg.authenticate(
   *   p_username => 'user@example.com'
   *   , p_password => 'mypassword'
   * ) then
   *   dbms_output.put_line('Authentication successful');
   * end if;
   *
   * @param p_username varchar2 User's email address
   * @param p_password varchar2 User's password
   * @return boolean TRUE if authentication successful, FALSE otherwise
   */
  function authenticate(
    p_username in lib_users.email_address%type
    , p_password in lib_users.password%type
  ) return boolean;

  /**
   * Strict variant of authenticate(): raises a specific error code for
   * each failure mode instead of collapsing them into a single FALSE.
   * Use this from APEX page processes / REST endpoints that need to
   * surface a meaningful message ("account locked" vs "wrong password"
   * vs "user not found") to the caller.
   *
   * Codes raised (see lib_errors_pkg):
   *   c_user_not_found     -20101
   *   c_account_inactive   -20102
   *   c_account_locked     -20103   (reserved — wired in once lockout
   *                                   policy is implemented)
   *   c_password_invalid   -20104
   *
   * On success returns the lib_users.id of the authenticated user.
   * Always emits a corresponding lib_event_pkg event (LOGIN_SUCCESS or
   * LOGIN_FAIL_*).
   */
  function authenticate_strict(
    p_username in lib_users.email_address%type
    , p_password in lib_users.password%type
  ) return lib_users.id%type;

  /**
   * Authenticates a user with application code
   * For API or application-to-application authentication
   *
   * @example
   * if lib_authentication_pkg.authentication_with_app_code(
   *   p_username => 'user@example.com'
   *   , p_app_code => 'APP001'
   * ) then
   *   dbms_output.put_line('App authentication successful');
   * end if;
   *
   * @param p_username varchar2 User's email address
   * @param p_app_code varchar2 Application authentication code
   * @return boolean TRUE if authentication successful, FALSE otherwise
   */
  function authentication_with_app_code(
    p_username in lib_users.email_address%type
    , p_app_code in lib_applications.code%type
  ) return boolean;

  /**
   * Authenticates a user using email and MFA token
   * Handles account lockout and session creation
   *
   * @example
   * if lib_authentication_pkg.authentication_with_email_token(
   *   p_username => 'user@example.com'
   *   , p_token => '123456'
   * ) then
   *   dbms_output.put_line('MFA authentication successful');
   * end if;
   *
   * @param p_username varchar2 User's email address
   * @param p_token varchar2 MFA token
   * @return boolean TRUE if authentication successful, FALSE otherwise
   */
  function authentication_with_email_token(
    p_username in lib_users.email_address%type
    , p_token in varchar2
  ) return boolean;

  /**
   * Authenticates a user using recovery code
   * Used when primary MFA method is unavailable
   *
   * @example
   * if lib_authentication_pkg.authentication_with_recovery_code(
   *   p_username => 'user@example.com'
   *   , p_recovery_code => 'ABCD-1234-EFGH'
   * ) then
   *   dbms_output.put_line('Recovery authentication successful');
   * end if;
   *
   * @param p_username varchar2 User's email address
   * @param p_recovery_code varchar2 Recovery code
   * @return boolean TRUE if authentication successful, FALSE otherwise
   */
  function authentication_with_recovery_code(
    p_username in lib_users.email_address%type
    , p_recovery_code in varchar2
  ) return boolean;

  /**
   * Hashes a password using the configured algorithm
   *
   * @example
   * declare
   *   l_hash varchar2(4000);
   * begin
   *   l_hash := lib_authentication_pkg.hash(p_password => 'mypassword');
   * end;
   *
   * @param p_password varchar2 Plain text password
   * @return varchar2 Hashed password
   */
  function hash(
    p_password in varchar2
  ) return varchar2;

  /**
   * Verifies a password against a hash
   *
   * @example
   * if lib_authentication_pkg.verify(
   *   p_password => 'mypassword'
   *   , p_hashed_password => l_stored_hash
   * ) then
   *   dbms_output.put_line('Password matches');
   * end if;
   *
   * @param p_password varchar2 Plain text password
   * @param p_hashed_password varchar2 Hashed password to compare against
   * @return boolean TRUE if password matches, FALSE otherwise
   */
  function verify(
    p_password in varchar2
    , p_hashed_password in varchar2
  ) return boolean;

  /**
   * Post-authentication processing
   * Creates session, logs activity, updates user data
   *
   * @example
   * if lib_authentication_pkg.post_authentication(
   *   p_user_id => 123
   *   , p_ip_address => '192.168.1.1'
   * ) then
   *   dbms_output.put_line('Post-auth processing complete');
   * end if;
   *
   * @param p_user_id number User ID
   * @param p_ip_address varchar2 Client IP address
   * @param p_user_agent varchar2 Client user agent string
   * @return boolean TRUE if successful, FALSE otherwise
   */
  function post_authentication(
    p_user_id          in lib_users.id%type
    , p_ip_address       in varchar2 default null
    , p_user_agent       in varchar2 default null
    , p_apex_session_id  in number   default null
    , p_expires_at       in timestamp default null
    , p_mfa_verified     in boolean   default false
  ) return boolean;

  /**
   * Sets the authentication scheme for the current session
   * Used by APEX authentication schemes
   *
   * @example
   * if lib_authentication_pkg.set_authentication_scheme(
   *   p_username => 'user@example.com'
   *   , p_password => 'mypassword'
   * ) then
   *   dbms_output.put_line('Auth scheme set successfully');
   * end if;
   *
   * @param p_username varchar2 User's email address
   * @param p_password varchar2 User's password
   * @return boolean TRUE if successful, FALSE otherwise
   */
  function set_authentication_scheme(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean;

  /**
   * Updates password hash for a user
   * Used for password resets and changes
   *
   * @example
   * if lib_authentication_pkg.update_hash(
   *   p_user_id => 123
   *   , p_new_password => 'newpassword'
   * ) then
   *   dbms_output.put_line('Password hash updated');
   * end if;
   *
   * @param p_user_id number User ID
   * @param p_new_password varchar2 New password to hash and store
   * @return boolean TRUE if successful, FALSE otherwise
   */
  function update_hash(
    p_user_id in lib_users.id%type
    , p_new_password in varchar2
  ) return boolean;

  /**
   * APEX Custom Authentication Scheme entry points.
   * Parameter-less wrappers because APEX auth scheme fields
   * only accept function/procedure names without arguments.
   * Reads credentials from APEX session state (V('P101_USERNAME'), etc.).
   */

  -- Check if a user exists and is active by email address.
  -- Used by the two-step login flow: Page 1 validates email,
  -- Page 2 validates password.
  function user_exists(
    p_email in lib_users.email_address%type
  ) return boolean;

  -- CHECK_USER scheme: validates only that the email exists (Page 1).
  -- APEX passes p_username / p_password from the login form.
  function apex_check_user(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean;

  -- CHECK_USER post-auth: stores APP_USER for Stage 2 reuse.
  procedure apex_post_check_user;

  -- STANDARD_LOGIN scheme: full email + password authentication.
  function apex_authenticate(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean;

  -- STANDARD_LOGIN post-auth: sets nxs_ctx user_id, tracks session.
  procedure apex_post_auth;

  -- Configuration Procedure: selects CHECK_USER on Page 1,
  -- STANDARD_LOGIN otherwise. Set on BOTH schemes.
  procedure apex_configure_scheme(
    p_configuration in out nocopy apex_authentication.t_configuration
  );

  -- LOGIN_WITH_TOTP: verifies 6-digit TOTP code.
  function apex_verify_totp(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean;

  -- LOGIN_WITH_EMAIL_TOKEN: verifies email MFA token.
  function apex_verify_email_token(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean;

  -- LOGIN_WITH_EMAIL_TOKEN direct link entry point (Page 4).
  -- Reads the email from the token, then calls apex_authentication.login
  -- so the standard auth scheme handles the rest.
  procedure apex_login_email_token(
    p_token in varchar2
  );

  -- LOGIN_WITH_RECOVERY_CODE: verifies recovery code.
  function apex_verify_recovery(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean;

  -- LOGIN_WITH_APP_CODE: verifies companion app code (future).
  function apex_verify_app_code(
    p_username in varchar2
    , p_password in varchar2
  ) return boolean;

  -- Shared MFA post-auth: marks session as MFA-verified, redirects to dashboard.
  procedure apex_post_mfa;

  -- Return the APEX page number for the user's primary MFA method.
  -- Returns 3 (TOTP), 4 (Email), or 5 (Recovery). NULL if no MFA.
  function get_primary_mfa_page return number;

  -- Return the APEX page number for the user's secondary MFA method.
  -- Returns 3 (TOTP), 4 (Email), or 5 (Recovery). NULL if no secondary.
  function get_secondary_mfa_page return number;

  -- Verify Function: returns TRUE if nxs_ctx user_id is set
  -- (= fully authenticated past stage 2).
  function apex_verify_session return boolean;

  /**
   * Ends the CURRENT caller's lib_session row (is_active=false, end_time=now,
   * expires_at=now). Intended to be called via an AJAX on-demand process
   * immediately BEFORE the browser is redirected to apex_authentication.logout
   * (or &LOGOUT_URL.), so the DB-side session record matches the APEX-side
   * teardown.
   *
   * No-op (and never raises) when the current session cannot be resolved or
   * the row is already inactive — logout must always appear to succeed.
   *
   * Counterpart to lib_session_pkg.apex_terminate_session, which refuses to
   * terminate the caller's own session and is reserved for "sign out another
   * device" flows.
   */
  procedure apex_logout;

end lib_authentication_pkg;
/
