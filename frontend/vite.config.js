import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { assertHostedBuildDisablesExecution } from './src/config/hostedBuildGuard.js';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ mode, command }) => {
  // Third argument '' loads ALL variables from frontend/.env for use in this config file
  // (which runs in Node). Only VITE_-prefixed ones are ever exposed to browser code.
  const env = loadEnv(mode, root, '');
  // A hosted build without the execution flag must fail, not ship a form (hostedBuildGuard.js).
  if (command === 'build') assertHostedBuildDisablesExecution({ ...process.env, ...env });
  const apiTarget = env.API_PROXY_TARGET || 'http://localhost:4000';

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      strictPort: true,
      // Same-origin in development: the browser calls /api on :5173 and Vite forwards it
      // to the API. No CORS preflights, and cookies behave as in production (docs/auth-design.md §4).
      proxy: { '/api': { target: apiTarget } },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.js'],
      include: ['src/**/*.test.{js,jsx}'],
      css: false,
    },
  };
});
