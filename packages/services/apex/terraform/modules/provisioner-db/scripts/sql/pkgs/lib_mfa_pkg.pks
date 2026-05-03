/**
 * Multi-Factor Authentication Package
 * Provides comprehensive MFA functions including TOTP, email tokens, and recovery codes
 *
 * References:
 * - Based on oos_util_totp for TOTP implementation
 * - https://github.com/google/google-authenticator/wiki
 * - https://community.oracle.com/thread/3905510
 *
 * @author System
 * @created 2025
 */
create or replace package lib_mfa_pkg
as

  -- TOTP Functions (from oos_util_totp)

  /**
   * Generates a secret key for TOTP
   * Creates a Base32-encoded random string
   *
   * @example
   * declare
   *   l_secret varchar2(100);
   * begin
   *   l_secret := lib_mfa_pkg.generate_secret(p_length => 16);
   * end;
   *
   * @param p_length number Length of secret (default 16)
   * @return varchar2 Base32-encoded secret
   */
  function generate_secret(
    p_length in number default 16
  ) return varchar2;

  /**
   * Formats a key URI for QR code generation
   * Creates otpauth:// URI for Google Authenticator
   *
   * @example
   * declare
   *   l_uri varchar2(4000);
   * begin
   *   l_uri := lib_mfa_pkg.format_key_uri(
   *     p_label_accountname => 'user@example.com'
   *     , p_label_issuer => 'MyApp'
   *     , p_secret => l_secret
   *   );
   * end;
   *
   * @param p_type number OTP type (reserved for future use)
   * @param p_label_accountname varchar2 User's account name/email
   * @param p_label_issuer varchar2 Application name
   * @param p_secret varchar2 Secret key
   * @param p_issuer varchar2 Issuer (optional)
   * @param p_algorithm varchar2 Hash algorithm (reserved)
   * @param p_digits number Number of digits (reserved)
   * @param p_counter number Counter for HOTP (reserved)
   * @param p_period number Time period in seconds (reserved)
   * @return varchar2 otpauth:// URI
   */
  function format_key_uri(
    p_type in number default null
    , p_label_accountname in varchar2
    , p_label_issuer in varchar2
    , p_secret in varchar2
    , p_issuer in varchar2 default null
    , p_algorithm in varchar2 default null
    , p_digits in number default null
    , p_counter in number default null
    , p_period in number default null
  ) return varchar2;

  /**
   * Generates a time-based OTP
   * Creates a 6-digit OTP based on current time
   *
   * @example
   * declare
   *   l_otp varchar2(10);
   * begin
   *   l_otp := lib_mfa_pkg.generate_otp(p_secret => l_secret);
   * end;
   *
   * @param p_secret varchar2 Secret key
   * @param p_offset number Time offset in seconds (default 0)
   * @return varchar2 6-digit OTP
   */
  function generate_otp(
    p_secret in varchar2
    , p_offset in number default 0
  ) return varchar2;

  /**
   * Validates a time-based OTP
   * Checks if OTP is valid within time skew window
   *
   * @example
   * if lib_mfa_pkg.validate_otp(
   *   p_secret => l_secret
   *   , p_otp => 123456
   * ) = 1 then
   *   dbms_output.put_line('OTP is valid');
   * end if;
   *
   * @param p_secret varchar2 Secret key
   * @param p_otp number OTP to validate
   * @param p_skew number Time skew in seconds (default 30)
   * @return number 1 if valid, 0 if invalid
   */
  function validate_otp(
    p_secret in varchar2
    , p_otp in number
    , p_skew in number default 30
  ) return number;

  -- MFA Management Functions

  /**
   * Adds an authenticator for a user
   * Stores secret and enables TOTP authentication
   *
   * @param p_user_id number User ID
   * @param p_secret varchar2 TOTP secret
   * @return number Authenticator ID
   */
  function add_authenticator(
    p_user_id in lib_users.id%type
    , p_secret in varchar2
  ) return number;

  /**
   * Removes an authenticator for a user
   *
   * @param p_user_id number User ID
   * @param p_authenticator_id number Authenticator ID
   */
  procedure remove_authenticator(
    p_user_id in lib_users.id%type
    , p_authenticator_id in number
  );

  /**
   * Checks MFA status for a user
   * Returns JSON with MFA configuration
   *
   * @param p_user_id number User ID
   * @return varchar2 JSON with MFA status
   */
  function check_mfa_status(
    p_user_id in lib_users.id%type
  ) return varchar2;

  /**
   * Enables MFA for a user
   *
   * @param p_user_id number User ID
   */
  procedure enable_mfa_on_user(
    p_user_id in lib_users.id%type
  );

  /**
   * Disables MFA for a user
   *
   * @param p_user_id number User ID
   */
  procedure disable_mfa_on_user(
    p_user_id in lib_users.id%type
  );

  /**
   * Manages MFA authentication type for user
   *
   * @param p_user_id number User ID
   * @param p_auth_type varchar2 Authentication type
   * @param p_auth_order number Order preference
   * @return number Record ID
   */
  function manage_mfa_auth_type_user(
    p_user_id in lib_users.id%type
    , p_auth_type in varchar2
    , p_auth_order in number
  ) return number;

  -- Token Management Functions

  /**
   * Generates a token for email/SMS MFA
   *
   * @param p_user_id number User ID
   * @param p_token_type varchar2 Token type (EMAIL, SMS, PASSWORD_RESET)
   * @param p_expiry_minutes number Expiry time in minutes
   * @return varchar2 Generated token
   */
  function generate_token(
    p_user_id in lib_users.id%type
    , p_token_type in varchar2 default 'EMAIL'
    , p_expiry_minutes in number default 15
  ) return varchar2;

  /**
   * Manages token lifecycle
   *
   * @param p_user_id number User ID
   * @param p_token varchar2 Token string
   * @param p_action varchar2 Action type
   * @return number Token ID
   */
  function manage_token(
    p_user_id in lib_users.id%type
    , p_token in varchar2
    , p_action in varchar2
  ) return number;

  /**
   * Validates a token
   *
   * @param p_user_id number User ID
   * @param p_token varchar2 Token to validate
   * @return boolean TRUE if valid
   */
  function validate_token(
    p_user_id in lib_users.id%type
    , p_token in varchar2
  ) return boolean;

  /**
   * Gets user ID from token
   *
   * @param p_token varchar2 Token string
   * @param p_token_type varchar2 Token type
   * @return number User ID or NULL
   */
  function get_user_from_token(
    p_token in varchar2
    , p_token_type in varchar2
  ) return number;

  /**
   * Invalidates a token
   *
   * @param p_token varchar2 Token to invalidate
   */
  procedure invalidate_token(
    p_token in varchar2
  );

  /**
   * Manages OTP lifecycle
   *
   * @param p_user_id number User ID
   * @param p_otp varchar2 OTP code
   * @return number OTP ID
   */
  function manage_otp(
    p_user_id in lib_users.id%type
    , p_otp in varchar2
  ) return number;

  /**
   * Terminates an OTP
   *
   * @param p_otp_id number OTP ID
   */
  procedure terminate_otp(
    p_otp_id in number
  );

  -- Recovery Code Functions

  /**
   * Saves a recovery code for a user
   *
   * @param p_user_id number User ID
   * @param p_code varchar2 Recovery code
   * @return number Recovery code ID
   */
  function save_recovery_code(
    p_user_id in lib_users.id%type
    , p_code in varchar2
  ) return number;

  /**
   * Validates a recovery code
   *
   * @param p_user_id number User ID
   * @param p_code varchar2 Recovery code to validate
   * @return boolean TRUE if valid
   */
  function validate_recovery_code(
    p_user_id in lib_users.id%type
    , p_code in varchar2
  ) return boolean;

  /**
   * Removes recovery codes for a user
   *
   * @param p_user_id number User ID
   */
  procedure remove_recovery_codes(
    p_user_id in lib_users.id%type
  );

  /**
   * Terminates a recovery code
   *
   * @param p_code_id number Recovery code ID
   */
  procedure terminate_recovery_code(
    p_code_id in number
  );

  -- Token Sending Procedures

  /**
   * Sends token via email/SMS
   *
   * @param p_user_id number User ID
   * @param p_token varchar2 Token to send
   * @param p_method varchar2 Delivery method (EMAIL, SMS)
   */
  procedure send_token_procedure(
    p_user_id in lib_users.id%type
    , p_token in varchar2
    , p_method in varchar2 default 'EMAIL'
  );

  -- ===== High-level user-facing TOTP enrollment flow =====

  /**
   * Generates a fresh TOTP secret for the user and the otpauth:// URI
   * for QR-code rendering. Does NOT save anything yet — the user must
   * scan the QR and confirm via complete_enrollment to persist.
   *
   * @param p_user_id User ID
   * @param p_issuer Display name of the issuer (e.g. 'Nexus')
   * @param p_secret OUT Base32 secret (display under QR for manual entry)
   * @param p_uri    OUT otpauth://totp/<issuer>:<email>?secret=...&issuer=...
   */
  procedure start_enrollment(
    p_user_id in lib_users.id%type
    , p_issuer  in varchar2 default 'Nexus'
    , p_secret  out varchar2
    , p_uri     out varchar2
  );

  /**
   * Verifies the OTP against the pending secret; on success persists the
   * authenticator, marks the user as MFA-active, and generates a fresh
   * batch of recovery codes (returned colon-delimited for one-time display).
   *
   * @param p_user_id User ID
   * @param p_secret  The pending Base32 secret returned by start_enrollment
   * @param p_otp     6-digit code the user typed from their authenticator
   * @return Colon-delimited recovery codes (empty string on OTP failure)
   */
  function complete_enrollment(
    p_user_id in lib_users.id%type
    , p_secret  in varchar2
    , p_otp     in varchar2
    , p_recovery_count in number default 8
  ) return varchar2;

  /**
   * Disable MFA for the user. Requires a current valid OTP (or recovery
   * code via lib_mfa_pkg.validate_recovery_code first) — caller is
   * responsible for providing the verified OTP.
   * Removes all authenticators + recovery codes and clears is_mfa_active.
   *
   * @param p_user_id User ID
   * @param p_otp     Current 6-digit code the user typed
   * @return TRUE if disabled, FALSE if the OTP did not validate
   */
  function disable_for_user(
    p_user_id in lib_users.id%type
    , p_otp     in varchar2
  ) return boolean;

  /**
   * Replace the user's recovery codes with a fresh batch.
   * Requires a valid current OTP.
   *
   * @return Colon-delimited new codes for one-time display
   *         (empty string on OTP failure)
   */
  function regenerate_recovery_codes(
    p_user_id in lib_users.id%type
    , p_otp     in varchar2
    , p_recovery_count in number default 8
  ) return varchar2;

  -- ===== Convenience wrappers for the current APEX session user =====
  -- These resolve the user via lib_rbac_pkg.get_current_user_id so pages
  -- don't have to pass :Pxx_USER_ID around.

  procedure start_enrollment_current(
    p_issuer in varchar2 default 'Nexus'
    , p_secret  out varchar2
    , p_uri     out varchar2
  );

  function complete_enrollment_current(
    p_secret in varchar2
    , p_otp    in varchar2
    , p_recovery_count in number default 8
  ) return varchar2;

  function disable_for_current_user(
    p_otp in varchar2
  ) return boolean;

  function regenerate_recovery_codes_current(
    p_otp in varchar2
    , p_recovery_count in number default 8
  ) return varchar2;

  -- ===== Email MFA =====

  /**
   * Enable email MFA for a user. Registers AUTH_TYPE='EMAIL' in
   * lib_mfa_auth_types_user. No secret needed — uses the user's
   * registered email address.
   *
   * @param p_user_id User ID
   * @param p_as_primary TRUE to set as primary method (default: auto — primary if no other method, secondary otherwise)
   */
  procedure enable_email_mfa(
    p_user_id in lib_users.id%type
    , p_as_primary in boolean default null
  );

  procedure enable_email_mfa_current(
    p_as_primary in boolean default null
  );

  /**
   * Disable email MFA for a user. If this was the primary method,
   * the secondary (if any) is promoted to primary.
   *
   * @param p_user_id User ID
   */
  procedure disable_email_mfa(
    p_user_id in lib_users.id%type
  );

  procedure disable_email_mfa_current;

  /**
   * Send an MFA verification email link. Generates a token, invalidates
   * any pending EMAIL_MFA tokens for the user, and sends the email.
   *
   * @param p_user_id User ID
   * @param p_apex_session_id APEX session to mark as verified on click
   * @param p_base_url Base URL for the verification link
   * @param p_expiry_minutes Token expiry (default 10)
   * @return varchar2 The generated token (for testing; callers don't normally need this)
   */
  function send_mfa_email_link(
    p_user_id in lib_users.id%type
    , p_apex_session_id in number
    , p_base_url in varchar2 default null
    , p_expiry_minutes in number default 10
  ) return varchar2;

  /**
   * Verify an email MFA token (called when user clicks the link).
   * Validates the token, marks the APEX session as MFA-verified,
   * and invalidates the token.
   *
   * @param p_token The token from the URL
   * @return number User ID if valid, NULL if invalid/expired
   */
  function verify_mfa_email_link(
    p_token in varchar2
  ) return number;

  /**
   * Verify a short numeric email MFA code (called when user types the code).
   * Validates the 6-digit code, marks the APEX session as MFA-verified,
   * and invalidates the token.
   *
   * @param p_code The 6-digit code from the email
   * @return number User ID if valid, NULL if invalid/expired
   */
  function verify_mfa_email_code(
    p_code in varchar2
  ) return number;

  -- ===== MFA Method Priority =====

  /**
   * Get MFA methods for a user as JSON array.
   * Returns: [{"type":"TOTP","order":1,"enabled":true},{"type":"EMAIL","order":2,"enabled":true}]
   *
   * @param p_user_id User ID
   * @return varchar2 JSON array
   */
  function get_mfa_methods(
    p_user_id in lib_users.id%type
  ) return varchar2;

  function get_mfa_methods_current return varchar2;

  /**
   * Set a method as primary (order=1). The other active method (if any)
   * becomes secondary (order=2). Raises error if the method is not enabled.
   *
   * @param p_user_id User ID
   * @param p_auth_type 'TOTP' or 'EMAIL'
   */
  procedure set_method_primary(
    p_user_id in lib_users.id%type
    , p_auth_type in varchar2
  );

  procedure set_method_primary_current(
    p_auth_type in varchar2
  );

  -- ===== Recovery Code Helpers =====

  /**
   * Count of active (unused) recovery codes for a user.
   */
  function get_active_recovery_count(
    p_user_id in lib_users.id%type
  ) return number;

  function get_active_recovery_count_current return number;

  /**
   * Get active recovery codes as colon-delimited string.
   * Caller is responsible for verifying the user's identity (OTP/password)
   * before calling this.
   */
  function get_recovery_codes(
    p_user_id in lib_users.id%type
  ) return varchar2;

  function get_recovery_codes_current return varchar2;

  -- ===== Session MFA Verification =====

  /**
   * Mark an APEX session as MFA-verified.
   */
  procedure mark_session_mfa_verified(
    p_apex_session_id in number
  );

  /**
   * Check if an APEX session has been MFA-verified.
   */
  function is_session_mfa_verified(
    p_apex_session_id in number
  ) return boolean;

end lib_mfa_pkg;
/
