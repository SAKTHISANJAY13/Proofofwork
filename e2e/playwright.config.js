import { defineConfig, devices } from '@playwright/test';
import { E2E, WITH_SANDBOX } from './config.js';

/**
 * End-to-end tests against the REAL stack: Vite frontend, Express API, the worker
 * (email via console transport), local MongoDB and Redis from docker compose.
 *
 *   npm run infra:up && npm run test:e2e
 *   npm run sandbox:up && npm run sandbox:build && npm run test:e2e:exec
 */
const SANDBOX_TESTS = ['**/evaluation.spec.js', '**/evidence.spec.js'];

const apiEnv = {
  NODE_ENV: 'development',
  LOG_LEVEL: 'warn',
  API_PORT: String(E2E.apiPort),
  FRONTEND_URL: E2E.frontendUrl,
  MONGODB_URI: E2E.mongoUri,
  REDIS_URL: E2E.redisUrl,
  // Never a paid call from these tests, whatever backend/.env says.
  AI_INSIGHTS_ENABLED: 'false',
};

export default defineConfig({
  testDir: './tests',
  // Grading needs the sandbox; the other journeys expect submissions to stay queued.
  ...(WITH_SANDBOX ? { testMatch: SANDBOX_TESTS } : { testIgnore: SANDBOX_TESTS }),
  fullyParallel: false,
  workers: 1, // one shared stack; tests run in order
  retries: 0,
  timeout: 30_000,
  reporter: [['list']],
  outputDir: './.output/results',
  globalSetup: './globalSetup.js',
  use: {
    baseURL: E2E.frontendUrl,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: [
    {
      command: 'npm run start -w backend',
      cwd: '..',
      url: `http://localhost:${E2E.apiPort}/api/health/ready`,
      env: apiEnv,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      // --bypass-lock: this is a separate, isolated instance; it may run while a developer's
      // own Vite (port 5173) is up.
      command: 'npm run dev -w frontend -- --port 5174 --bypass-lock',
      cwd: '..',
      url: E2E.frontendUrl,
      env: { API_PROXY_TARGET: `http://localhost:${E2E.apiPort}` },
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
