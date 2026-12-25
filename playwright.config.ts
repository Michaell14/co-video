import { defineConfig } from '@playwright/test';
import { CHROMIUM_ARGS, REPORTERS, dataDirectory, onboarded } from './e2e/run';

/**
 * End-to-end tests drive the real editor, the real collaboration server and the real render engine
 * in Chromium. WebGL runs on SwiftShader so the suite works on machines (and CI) without a GPU.
 *
 * Other ports give a run its own set of servers beside ones that are already up, for example to
 * test a changed server while a dev server keeps running.
 */
const EDITOR_PORT = Number(process.env.TANDEM_E2E_EDITOR_PORT ?? 5273);
const SERVER_PORT = Number(process.env.TANDEM_E2E_SERVER_PORT ?? 8797);
/** The editor that has no server of its own: see e2e/servers.spec.ts, which starts the servers it meets. */
const HOSTED_PORT = Number(process.env.TANDEM_E2E_HOSTED_PORT ?? EDITOR_PORT + 100);

export default defineConfig({
  testDir: 'e2e',
  // The builds have configurations of their own: playwright.smoke.config.ts and
  // playwright.hosted.config.ts.
  testIgnore: ['**/smoke/**', '**/hosted/**'],
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: REPORTERS,
  use: {
    baseURL: `http://localhost:${EDITOR_PORT}`,
    storageState: onboarded(
      `http://localhost:${EDITOR_PORT}`,
      `http://localhost:${HOSTED_PORT}`,
      // The hosted editor under a name that is not this computer's own: `WEBSITE` in e2e/own-servers.ts.
      `http://editor.localhost:${HOSTED_PORT}`,
    ),
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    // Every attempt is recorded and the recording is kept only when the attempt failed, so the
    // first failure of a test that passes when retried leaves a trace too.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { args: CHROMIUM_ARGS },
  },
  webServer: [
    {
      command: 'pnpm --filter @tandem/server exec tsx src/index.ts',
      // The suite creates far more projects from one address than a person would in an hour.
      env: {
        PORT: String(SERVER_PORT),
        DATA_DIR: dataDirectory(),
        HOST: '127.0.0.1',
        MAX_CREATES_PER_HOUR: '100000',
      },
      url: `http://localhost:${SERVER_PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: `pnpm --filter @tandem/editor exec vite --port ${EDITOR_PORT} --strictPort`,
      env: { TANDEM_SERVER: `http://localhost:${SERVER_PORT}` },
      url: `http://localhost:${EDITOR_PORT}/lab.html`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: `pnpm --filter @tandem/editor exec vite --port ${HOSTED_PORT} --strictPort`,
      // The address of the website goes into the line that people paste. Nothing is fetched from it.
      env: { VITE_SERVER_URL: 'none', VITE_SHARE_SITE: 'https://tandem.example/' },
      url: `http://localhost:${HOSTED_PORT}/lab.html`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
