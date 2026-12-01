import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./src/test/globalSetup.js'],
    hookTimeout: 60_000,
    testTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['src/**/*.test.js'], exclude: ['src/**/*.int.test.js'] },
      },
      {
        extends: true,
        // Integration files share one real Redis, so they must not run in parallel.
        test: { name: 'integration', include: ['src/**/*.int.test.js'], fileParallelism: false },
      },
      {
        extends: true,
        // The real sandbox VM. One container at a time, as in the worker (P8-9).
        test: {
          name: 'exec',
          include: ['test/exec/**/*.exec.test.js'],
          fileParallelism: false,
          testTimeout: 180_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
