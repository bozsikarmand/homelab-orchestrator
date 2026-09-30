import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';

// Runs AFTER setup-wizard.spec.ts (the zz- prefix pins the file order — the
// wizard spec assumes a fresh install; this spec completes it).
//
// Regression: enrolling TOTP on the Security page used to kill the session
// (the auth context kept a stale mfaEnrolled=false, the org-MFA gate never
// engaged, data requests 403ed, and the user landed on a bare shell until a
// full re-login). fce2f53e fixed it by refreshing the auth context; this
// spec keeps the fix.

const API_URL = process.env.E2E_API_URL || 'http://localhost:3001';

const ADMIN = {
  name: 'E2E Admin',
  email: `e2e-${Date.now()}@example.test`,
  password: `E2e-${crypto.randomBytes(9).toString('hex')}!`,
  orgName: 'E2E Org',
};

// --- RFC 6238 TOTP (SHA-1, 6 digits, 30s window) -----------------------------
function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = input.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totp(secretB32: string): string {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(code % 1_000_000).padStart(6, '0');
}

async function post(path: string, body?: unknown): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function ensureSetupComplete(): Promise<void> {
  const statusRes = await fetch(`${API_URL}/api/setup/status`);
  const status = await statusRes.json();
  if (status.isComplete) return;

  const welcomeRes = await post('/api/setup/welcome');
  if (!welcomeRes.ok) throw new Error(`setup welcome failed: ${await welcomeRes.text()}`);
  const providerRes = await post('/api/setup/provider', {
    type: 'PROXMOX',
    name: 'e2e-provider',
    region: 'homelab',
    credentials: {
      endpoint: 'http://127.0.0.1:18006',
      tokenId: 'e2e',
      tokenSecret: 'e2e',
      insecureTls: true,
    },
  });
  if (!providerRes.ok) throw new Error(`setup provider failed: ${await providerRes.text()}`);
  const adminRes = await post('/api/setup/admin', ADMIN);
  const adminBody = await adminRes.text();
  // Tolerate a resumed partial setup: a previous attempt may have created
  // the admin already while /api/setup/status still reports incomplete
  // (observed on the self-hosted runner's first real e2e run, 2026-09-30).
  if (!adminRes.ok && !adminBody.includes('Admin user already exists')) {
    throw new Error(`setup admin failed: ${adminBody}`);
  }
  const completeRes = await post('/api/setup/complete');
  if (!completeRes.ok) throw new Error(`setup complete failed: ${await completeRes.text()}`);
}

test.describe('MFA enrollment keeps the session (regression fce2f53e)', () => {
  test('enrolling TOTP on the Security page does not kill the session', async ({ page }) => {
    await ensureSetupComplete();

    // Login through the real UI
    await page.goto('/login');
    // The cookie-consent overlay covers the submit button — dismiss it
    // first (found 2026-09-30: the sign-in click timed out behind it).
    const acceptAll = page.getByRole('button', { name: /accept all/i });
    if (await acceptAll.isVisible().catch(() => false)) {
      await acceptAll.click();
    }
    await page.getByLabel(/email/i).fill(ADMIN.email);
    await page.getByLabel(/password/i).fill(ADMIN.password);
    await page.getByRole('button', { name: /sign in|log in/i }).click();
    await expect(page).toHaveURL(/^(?!.*login).*$/, { timeout: 15000 });

    // Security page → MFA section → enroll
    await page.goto('/settings/security');
    await page
      .getByRole('button', { name: /set up|authenticator/i })
      .first()
      .click();

    // The manual key renders in a <code> block — extract the base32 seed
    const secretCode = page.locator('code', { hasText: /^[A-Z2-7]{16,64}$/ }).first();
    await expect(secretCode).toBeVisible({ timeout: 15000 });
    const secret = ((await secretCode.innerText()) || '').trim();

    // Enter the current TOTP and confirm
    await page.getByPlaceholder('000000').fill(totp(secret));
    await page.getByRole('button', { name: /verify|confirm|activate/i }).click();
    // Wait for the verify-success toast ('MFA has been enabled') — it fires
    // ONLY in the verify mutation's onSuccess, i.e. after the server
    // committed. Both earlier waits raced: the negative 'No MFA methods'
    // text is hidden while the enroll dialog is open, and getByText is
    // case-insensitive — the dialog's help text ('...your authenticator
    // app...') matched 'Authenticator' before the verify round-trip.
    await expect(page.getByText(/MFA has been enabled/i)).toBeVisible({ timeout: 15000 });

    // --- the regression assertions: the session must stay alive -------------
    // 1. no redirect to /login, still on the security page
    await expect(page).toHaveURL(/settings\/security/);
    // 2. the layout still knows the user (footer shows the email)
    await expect(page.getByText(ADMIN.email).first()).toBeVisible({ timeout: 15000 });
    // 3. the server-side session is intact
    // /auth/me returns the { user, orgs, currentOrg, mfaEnrolled } envelope.
    const me = await page.request.get(`${API_URL}/api/auth/me`);
    expect(me.status()).toBe(200);
    const meBody = await me.json();
    expect(meBody.user?.email).toBe(ADMIN.email);
    expect(meBody.mfaEnrolled).toBe(true);
    // 4. a full reload keeps us logged in (fresh /me would 401 to /login
    //    had the enrollment invalidated the session)
    await page.reload();
    await expect(page).toHaveURL(/settings\/security/);
    await expect(page.getByText(ADMIN.email).first()).toBeVisible({ timeout: 15000 });
  });
});
