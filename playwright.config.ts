import { defineConfig, devices } from '@playwright/test'

// End-to-end tests against the built app, served by serve.mjs with its real
// security headers. Run them with `sh e2e/run.sh` (in a container with Chromium).
//
// Two servers: one without a library folder (books in the browser), and one
// with a library folder (the "server" project; see e2e/server-library.spec.ts).
// e2e/server-library.spec.ts puts books here too.
const LIBRARY_DIR = '/tmp/folio-fox-e2e-library'
const SERVER_SPEC = /server-library\.spec\.ts/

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
  webServer: [
    {
      command: 'node serve.mjs',
      url: 'http://127.0.0.1:8000/healthz',
      env: { PORT: '8000', SITE_DIR: 'dist' },
      reuseExistingServer: false,
    },
    {
      command: `rm -rf ${LIBRARY_DIR} && mkdir -p ${LIBRARY_DIR} && node serve.mjs`,
      url: 'http://127.0.0.1:8001/healthz',
      env: { PORT: '8001', SITE_DIR: 'dist', LIBRARY_DIR },
      reuseExistingServer: false,
    },
  ],
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: SERVER_SPEC },
    { name: 'phone', use: { ...devices['Pixel 7'] }, testIgnore: SERVER_SPEC },
    { name: 'server', use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:8001' }, testMatch: SERVER_SPEC },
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
