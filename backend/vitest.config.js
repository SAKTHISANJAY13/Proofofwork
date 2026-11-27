import { defineConfig } from 'vitest/config';

/**
 * Two test projects:
 * - unit (npm test): in-memory MongoDB replica set, in-memory rate-limit store, fake
 *   email queue. No Docker needed.
 * - integration (npm run test:integration): additionally needs the redis-test
 *   container (docker compose --profile test up -d redis-test).
 */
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
        // Integration files share one real Redis (and flush it between tests), so they
        // must not run in parallel with each other.
        test: { name: 'integration', include: ['src/**/*.int.test.js'], fileParallelism: false },
      },
    ],
  },
});
