import { defineConfig, devices } from '@playwright/test'

// End-to-end tests against the built app, served by serve.mjs with its real
// security headers. Run them with `sh e2e/run.sh` (in a container with Chromium).
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8000',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node serve.mjs',
    url: 'http://127.0.0.1:8000/healthz',
    env: { PORT: '8000', SITE_DIR: 'dist' },
    reuseExistingServer: false,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
    // WebKit needs `allow-scripts` for events in book frames, so there the
    // CSP is what stops scripts. Run the EPUB reading and security tests.
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testMatch: /epub\.spec\.ts/,
      grep: /tries to run scripts|reads and turns pages|keys still work|Content Security/,
    },
  ],
})
