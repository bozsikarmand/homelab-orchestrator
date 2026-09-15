import { test, expect } from '@playwright/test';

/**
 * APEX smoke suite. These tests deliberately stay shallow: they prove the
 * ORDS/APEX stack is serving the app and the login flow is intact. Deep
 * page logic belongs in utPLSQL (PL/SQL) and the orchestrator API tests.
 */

test.describe('APEX smoke', () => {
  test('the APEX login page loads and offers the login form', async ({ page }) => {
    const response = await page.goto('/');
    expect(response?.status()).toBeLessThan(400);

    // APEX login renders username/password inputs regardless of theme
    await expect(page.locator('#P9999_USERNAME, input[name="p_t01"]').first()).toBeVisible();
    await expect(page.locator('#P9999_PASSWORD, input[type="password"]').first()).toBeVisible();
  });

  test('login with a workspace user reaches the home page', async ({ page }) => {
    test.skip(
      !process.env.APEX_E2E_USER || !process.env.APEX_E2E_PASSWORD,
      'APEX_E2E_USER / APEX_E2E_PASSWORD not configured'
    );

    await page.goto('/');
    const user = page.locator('#P9999_USERNAME, input[name="p_t01"]').first();
    const pass = page.locator('#P9999_PASSWORD, input[type="password"]').first();
    await user.fill(process.env.APEX_E2E_USER!);
    await pass.fill(process.env.APEX_E2E_PASSWORD!);
    await page.locator('#LOGIN, button[type="submit"]').first().click();

    // Successful login leaves the login page (APEX shows the app home)
    await expect(page).not.toHaveURL(/login|session-lobby/i, { timeout: 15_000 });
  });

  test('unauthenticated deep links redirect to login', async ({ page }) => {
    await page.goto('/some-protected-page');
    await expect(page).toHaveURL(/login|session/i, { timeout: 15_000 });
  });
});
