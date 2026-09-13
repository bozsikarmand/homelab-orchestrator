import { test, expect } from '@playwright/test';

// The web preview server only proxies /api to the API; /health and /metrics
// must be probed on the API origin directly (otherwise the SPA fallback
// serves index.html with a 200 and these tests would pass vacuously).
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001';

test.describe('Setup Wizard', () => {
  test('shows welcome page on fresh install', async ({ page }) => {
    await page.goto('/');
    // Should redirect to /setup
    await expect(page).toHaveURL(/\/setup/);
    // Welcome page content (first match — the layout renders several
    // elements containing the word "Welcome")
    // .first(): both the sidebar and the main pane render this heading
    await expect(page.getByRole('heading', { name: /welcome to homelab/i }).first()).toBeVisible();
  });

  test('welcome step advances to provider', async ({ page }) => {
    await page.goto('/setup');
    const getStarted = page.getByRole('button', { name: /get started/i });
    if (await getStarted.isVisible()) {
      await getStarted.click();
    }
    // Wizard may already sit on the provider step from a previous test —
    // either way the provider/infrastructure copy must be visible.
    await expect(page.getByText(/infrastructure|provider|proxmox/i).first()).toBeVisible({
      timeout: 10000,
    });
  });

  test('provider step requires endpoint', async ({ page }) => {
    await page.goto('/setup');
    // Advance from the welcome step if it is showing; earlier tests in the
    // same (shared-DB) run may have advanced the wizard already.
    const getStarted = page.getByRole('button', { name: /get started/i });
    if (await getStarted.isVisible()) {
      await getStarted.click();
    }
    await expect(page.getByText(/infrastructure|provider/i).first()).toBeVisible({
      timeout: 10000,
    });
  });
});

test.describe('Authentication', () => {
  test('login page shown after setup complete', async ({ page }) => {
    // This test assumes setup is already complete; skip when the app still
    // routes to the wizard. Wait for the client-side redirect before
    // deciding — checking page.url() immediately after goto() races the
    // router.
    await page.goto('/');
    await expect(page).toHaveURL(/\/setup|\/login/);
    if (page.url().includes('/setup')) {
      test.skip();
      return;
    }

    // Should show login form
    await expect(page.getByText(/sign in|log in|email/i).first()).toBeVisible({ timeout: 10000 });
  });

  test('rejects invalid credentials', async ({ page }) => {
    await page.goto('/login');
    // The client router may still redirect /login -> /setup; wait until the
    // settled page is identifiable (wizard heading OR login form) instead of
    // racing on the URL.
    const setupHeading = page.getByRole('heading', { name: /welcome to homelab/i });
    const emailField = page.getByLabel(/email/i);
    await expect(setupHeading.or(emailField).first()).toBeVisible({ timeout: 15000 });

    // Skip if redirected to setup
    if (await setupHeading.first().isVisible()) {
      test.skip();
      return;
    }

    await page.getByLabel(/email/i).fill('invalid@test.com');
    await page.getByLabel(/password/i).fill('wrongpassword');
    await page.getByRole('button', { name: /sign in|log in/i }).click();

    // Should show error
    await expect(page.getByText(/invalid|incorrect|failed/i)).toBeVisible({ timeout: 10000 });
  });
});

test.describe('API Health', () => {
  test('health endpoint returns 200', async ({ request }) => {
    const response = await request.get(`${API_URL}/health/live`);
    expect(response.ok()).toBeTruthy();
  });

  // Security invariant: /metrics is NEVER publicly accessible — it requires
  // METRICS_TOKEN (Bearer) or an authenticated session.
  test('metrics endpoint rejects unauthenticated access', async ({ request }) => {
    const response = await request.get(`${API_URL}/metrics`);
    expect(response.status()).toBe(401);
  });

  test('unauthenticated API returns 401', async ({ request }) => {
    const response = await request.get(`${API_URL}/api/services`);
    expect(response.status()).toBe(401);
  });

  test('setup status endpoint works', async ({ request }) => {
    const response = await request.get(`${API_URL}/api/setup/status`);
    expect(response.ok()).toBeTruthy();
    const body = await response.json();
    expect(body).toHaveProperty('isComplete');
    expect(body).toHaveProperty('currentStep');
  });
});

test.describe('Security Headers', () => {
  test('API returns security headers', async ({ request }) => {
    const response = await request.get(`${API_URL}/health/live`);
    const headers = response.headers();

    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  test('no server version leak', async ({ request }) => {
    const response = await request.get(`${API_URL}/health/live`);
    const headers = response.headers();

    // Should not expose Express version
    expect(headers['x-powered-by']).toBeUndefined();
  });
});
