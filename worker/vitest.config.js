import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['src/**/*.test.js'], exclude: ['src/**/*.int.test.js'] },
      },
      { extends: true, test: { name: 'integration', include: ['src/**/*.int.test.js'] } },
    ],
  },
});
