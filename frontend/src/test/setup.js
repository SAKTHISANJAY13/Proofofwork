import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { clearCookies } from './fakeBackend.js';

afterEach(() => {
  if (typeof document === 'undefined') return; // tests running in the node environment
  cleanup();
  clearCookies();
  localStorage.clear();
  sessionStorage.clear();
});
