import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'scripts/test/**/*.test.ts'],
    environment: 'node',
    // The limits are there to end a test or a hook that hangs, not to time one that works. The
    // longest tests take seconds on a quiet machine and a few times as long on a busy one.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
