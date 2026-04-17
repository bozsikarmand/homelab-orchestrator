/**
 * Altcha PL/SQL implementation — proof-of-work CAPTCHA alternative.
 *
 * Altcha is a privacy-friendly CAPTCHA replacement: the server hands the
 * client a SHA-256 challenge with a random salt and bounded "secret number".
 * The client brute-forces the number client-side (a few hundred ms of
 * SHA-256 hashing in JS) and submits the answer. The server verifies the
 * answer + an HMAC signature it issued, optionally enforcing single-use
 * (replay protection) and expiry.
 *
 * Spec: https://altcha.org/docs/v2/server-integration/
 *
 * Typical usage (APEX page):
 *   1. AJAX/process: l_json := lib_altcha_pkg.create_challenge(p_secret => :G_ALTCHA_SECRET);
 *      return l_json to the Altcha widget on the page.
 *   2. Form-submit process: lib_altcha_pkg.verify_solution(:P1_ALTCHA, :G_ALTCHA_SECRET)
 *      → reject submission if FALSE.
 *
 * Cryptography: pure DBMS_CRYPTO (SHA-256, HMAC-SHA256, randombytes) — no
 * Java needed.
 *
 * @author System
 * @created 2026
 */
create or replace package lib_altcha_pkg
as

  -- ===========================================================
  -- Types
  -- ===========================================================
  type t_challenge is record (
    algorithm  varchar2(20),
    challenge  varchar2(200),
    max_number number,
    salt       varchar2(400),
    signature  varchar2(200)
  );

  -- ===========================================================
  -- Challenge generation
  -- ===========================================================

  /**
   * Build a fresh challenge as a record.
   *
   * @param p_secret      HMAC secret (server-side; never expose to client).
   *                      32+ random bytes recommended; rotate periodically.
   * @param p_max_number  Upper bound for the secret number the client must
   *                      brute-force. Higher = more client work. 1e6 ~250ms
   *                      on a modern desktop, 1e5 ~25ms.
   * @param p_expiry_secs Challenge validity window. After this verify_solution
   *                      will reject the answer. Default 10 minutes.
   */
  function create_challenge(
    p_secret      in varchar2,
    p_max_number  in number   default 1000000,
    p_expiry_secs in number   default 600
  ) return t_challenge;

  /**
   * Same, but returns the JSON payload the Altcha JS widget expects directly.
   */
  function create_challenge_json(
    p_secret      in varchar2,
    p_max_number  in number   default 1000000,
    p_expiry_secs in number   default 600
  ) return clob;

  -- ===========================================================
  -- Verification
  -- ===========================================================

  /**
   * Verify a base64-encoded JSON payload returned by the Altcha widget.
   * Checks (in order):
   *   1. base64 decode + JSON parse
   *   2. algorithm == 'SHA-256'
   *   3. sha256(salt + number) == challenge   (the actual proof-of-work)
   *   4. hmac_sha256(challenge, secret) == signature   (server's mark)
   *   5. salt has not expired (if it carries ?expires=...)
   *   6. signature not already used   (if p_check_replay = true)
   *
   * @param p_payload_b64  base64 string posted by client
   * @param p_secret       same secret used in create_challenge
   * @param p_check_replay if TRUE, store signature in lib_altcha_used and
   *                       reject if already present (single-use). Recommended.
   * @return TRUE iff every check passes.
   */
  function verify_solution(
    p_payload_b64  in clob,
    p_secret       in varchar2,
    p_check_replay in boolean default true
  ) return boolean;

  /**
   * Same, but raises with a descriptive ORA-20xxx for each failure mode.
   * Useful inside APEX page processes where you want apex_error to surface
   * the reason in the inline notification.
   */
  procedure verify_solution_strict(
    p_payload_b64  in clob,
    p_secret       in varchar2,
    p_check_replay in boolean default true
  );

  -- ===========================================================
  -- Maintenance
  -- ===========================================================

  /**
   * Purge replay-protection rows older than p_keep_seconds. Schedule via
   * DBMS_SCHEDULER once a day; rows expire naturally with the challenge,
   * so 1-day retention is plenty.
   */
  procedure purge_used(p_keep_seconds in number default 86400);

end lib_altcha_pkg;
/
