// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { assertHostedBuildDisablesExecution as assertBuild } from './hostedBuildGuard.js';
import config from '../../vite.config.js';

describe('a hosted (Vercel) build', () => {
  it('stops unless VITE_CODE_EXECUTION is exactly "disabled"', () => {
    for (const value of [undefined, '', 'enabled', 'Disabled', 'true', ' disabled']) {
      expect(() => assertBuild({ VERCEL: '1', VITE_CODE_EXECUTION: value }), String(value)).toThrow(
        /VITE_CODE_EXECUTION/,
      );
    }
  });

  it('builds when execution is disabled', () => {
    expect(() => assertBuild({ VERCEL: '1', VITE_CODE_EXECUTION: 'disabled' })).not.toThrow();
  });

  it('never affects a build or dev server anywhere else', () => {
    expect(() => assertBuild({})).not.toThrow();
    expect(() => assertBuild({ VITE_CODE_EXECUTION: 'enabled' })).not.toThrow();
    expect(() => assertBuild({ VERCEL: '' })).not.toThrow();
  });

  it('names no value in its message', () => {
    expect(() => assertBuild({ VERCEL: '1', VITE_CODE_EXECUTION: 'sekret-123' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('sekret-123') }),
    );
  });

  it('is wired into the real build, and only into a build', () => {
    const run = (command, env) => {
      const saved = { ...process.env };
      Object.assign(process.env, env);
      try {
        return config({ command, mode: 'production' });
      } finally {
        for (const key of Object.keys(env)) delete process.env[key];
        Object.assign(process.env, saved);
      }
    };
    expect(() => run('build', { VERCEL: '1' })).toThrow(/VITE_CODE_EXECUTION/);
    expect(() => run('build', { VERCEL: '1', VITE_CODE_EXECUTION: 'disabled' })).not.toThrow();
    expect(() => run('serve', { VERCEL: '1' })).not.toThrow(); // dev server
    expect(() => run('build', {})).not.toThrow(); // a local build
  });
});
