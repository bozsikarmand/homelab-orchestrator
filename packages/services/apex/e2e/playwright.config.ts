import { defineConfig, devices } from '@playwright/test';

/**
 * APEX end-to-end smoke tests.
 *
 * Targets a deployed APEX/ORDS instance. Configure via environment:
 *   APEX_E2E_BASE_URL  e.g. https://apex.example.com/ords/r/apex/workspace
 *   APEX_E2E_USER      workspace test user
 *   APEX_E2E_PASSWORD  workspace test user password
 *
 * Run locally:
 *   npm ci && npx playwright install chromium && npx playwright test
 *
 * In CI this runs as the (manual) `apex-e2e` job.
 */
export default defineConfig({
  testDir: './specs',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['html', { open: 'never' }], ['list']] : [['list']],
  use: {
    baseURL: process.env.APEX_E2E_BASE_URL ?? 'http://localhost:8080/ords/r/apex',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
