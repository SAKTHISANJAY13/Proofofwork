import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';

describe('worker logger', () => {
  it('logs an error without its message or extra properties', () => {
    let out = '';
    const logger = createLogger({ destination: { write: (line) => (out += line) } });
    const err = Object.assign(new Error('dup person@example.test'), {
      code: 11000,
      keyValue: { email: 'person@example.test' },
    });
    logger.error({ err }, 'Job failed');
    expect(out).toContain('Job failed');
    expect(out).toContain('11000');
    expect(out).not.toContain('person@example.test');
  });
});
