import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  // In CI keep the junit XML for the GitLab Tests tab AND a console list so
  // failing test names are visible directly in the job log (the XML alone
  // made every failure a manual artifact download).
  reporter: process.env.CI
    ? [['junit', { outputFile: '../../e2e-results.xml' }], ['list']]
    : 'html',
  timeout: 60000,

  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:8080',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
