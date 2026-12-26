import { defineConfig } from '@playwright/test';
import { certificate, PORT, SITE, TUNNELS_PORT } from './e2e/hosted/build';
import { pagesBrowserArgs } from './e2e/hosted/pages';
import { CHROMIUM_ARGS, REPORTERS, onboarded } from './e2e/run';

/**
 * The free site in a browser: what `pnpm build:hosted` writes, met the way GitHub Pages serves it.
 * No collaboration server stands behind the editor there, no header is ours, and the site is below
 * a path on an origin it shares with others.
 *
 * The run builds the site first, for the address it will have here (e2e/hosted/build.ts). The tests
 * start the servers they need themselves (e2e/hosted/pages.ts).
 */
export default defineConfig({
  testDir: 'e2e/hosted',
  globalSetup: './e2e/hosted/build.ts',
  outputDir: 'test-results/hosted',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: REPORTERS,
  use: {
    baseURL: SITE,
    storageState: onboarded(new URL(SITE).origin),
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: [...CHROMIUM_ARGS, ...pagesBrowserArgs({ pages: PORT, tunnels: TUNNELS_PORT }, certificate())],
    },
  },
});
