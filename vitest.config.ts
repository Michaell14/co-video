import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    environment: 'node',
    // The limit is there to end a test that hangs, not to time one that works. The longest tests
    // take four seconds on a quiet machine and have been measured at nineteen on two busy cores.
    testTimeout: 120_000,
  },
});
