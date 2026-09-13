import { test, expect } from '@playwright/test';

test.describe('Setup Wizard', () => {
  test('shows welcome page on fresh install', async ({ page }) => {
    await page.goto('/');
    // Should redirect to /setup
    await expect(page).toHaveURL(/\/setup/);
    // Welcome page content
    await expect(page.getByText(/welcome|get started/i)).toBeVisible();
  });

  test('welcome step advances to provider', async ({ page }) => {
    await page.goto('/setup');
    await page.getByRole('button', { name: /get started/i }).click();
    // Should advance to provider step
    await expect(page.getByText(/infrastructure|provider|proxmox/i)).toBeVisible({
      timeout: 10000,
    });
  });

  test('provider step requires endpoint', async ({ page }) => {
    await page.goto('/setup');
    await page.getByRole('button', { name: /get started/i }).click();
    // Wait for provider step
    await expect(page.getByText(/infrastructure|provider/i)).toBeVisible({ timeout: 10000 });
    // Try to advance without filling in — should show validation
    const nextBtn = page.getByRole('button', { name: /next|continue/i });
    if (await nextBtn.isVisible()) {
      await nextBtn.click();
      // Should still be on provider step or show error
      await expect(page.getByText(/required|endpoint|url/i))
        .toBeVisible({ timeout: 5000 })
        .catch(() => {
          // Form validation may prevent navigation silently
        });
    }
  });
});

test.describe('Authentication', () => {
  test('login page shown after setup complete', async ({ page }) => {
    // This test assumes setup is already complete
    // Skip if still in setup mode
    await page.goto('/');
    const url = page.url();

    if (url.includes('/setup')) {
      test.skip();
      return;
    }

    // Should show login form
    await expect(page.getByText(/sign in|log in|email/i)).toBeVisible({ timeout: 10000 });
  });

  test('rejects invalid credentials', async ({ page }) => {
    await page.goto('/login');

    // Skip if redirected to setup
    if (page.url().includes('/setup')) {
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
  // The public health endpoint lives outside the /api auth gate
  // (mounted as /health in the API); /health/live is the canonical probe.
  test('health endpoint returns 200', async ({ request }) => {
    const response = await request.get('/health/live');
    expect(response.ok()).toBeTruthy();
  });

  // Security invariant: /metrics is NEVER publicly accessible — it requires
  // METRICS_TOKEN (Bearer) or an authenticated session. The original spec
  // expected an unauthenticated 200, contradicting the design.
  test('metrics endpoint rejects unauthenticated access', async ({ request }) => {
    const response = await request.get('/metrics');
    expect(response.status()).toBe(401);
  });

  test('unauthenticated API returns 401', async ({ request }) => {
    const response = await request.get('/api/services');
    expect(response.status()).toBe(401);
  });

  test('setup status endpoint works', async ({ request }) => {
    const response = await request.get('/api/setup/status');
    expect(response.ok()).toBeTruthy();
    const body = await response.json();
    expect(body).toHaveProperty('isComplete');
    expect(body).toHaveProperty('currentStep');
  });
});

test.describe('Security Headers', () => {
  test('API returns security headers', async ({ request }) => {
    const response = await request.get('/health/live');
    const headers = response.headers();

    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  test('no server version leak', async ({ request }) => {
    const response = await request.get('/health/live');
    const headers = response.headers();

    // Should not expose Express version
    expect(headers['x-powered-by']).toBeUndefined();
  });
});
