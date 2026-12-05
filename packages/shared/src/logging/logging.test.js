import { describe, expect, it } from 'vitest';
import { loggableError, safeError } from './index.js';

const SECRET = 'person@example.test';

describe('safeError', () => {
  it('keeps the name, code and call sites of a duplicate key, not the value', () => {
    const err = Object.assign(new Error(`E11000 dup key: { email: "${SECRET}" }`), {
      name: 'MongoServerError',
      code: 11000,
      keyValue: { email: SECRET },
      errorResponse: { errmsg: SECRET },
      cause: new Error(SECRET),
    });
    const out = safeError(err);
    expect(out).toMatchObject({ name: 'MongoServerError', code: 11000 });
    expect(out.stack).toMatch(/^\s+at /);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('is not fooled by a message that looks like a stack frame', () => {
    const err = new Error(`bad input\n    at ${SECRET}:1:1`);
    expect(JSON.stringify(safeError(err))).not.toContain(SECRET);
  });

  it('keeps a bare name and drops anything else given as text', () => {
    expect(safeError('MongoNetworkError')).toBe('MongoNetworkError');
    expect(safeError(`could not reach ${SECRET}`)).toBe('[omitted]');
    expect(safeError(SECRET)).toBe('[omitted]');
  });

  it('refuses names and codes that carry data', () => {
    const out = safeError({ name: `x ${SECRET}`, code: SECRET, message: SECRET });
    expect(out).toEqual({ name: 'Error' });
  });

  it('keeps a message only when the code that made the error marked it', () => {
    expect(safeError(loggableError('Could not be stored (Error)')).message).toBe(
      'Could not be stored (Error)',
    );
    expect(safeError(Object.assign(new Error(SECRET), { safe: true }))).not.toHaveProperty(
      'message',
    );
  });

  it('reads the original behind a wrapped copy', () => {
    const raw = new TypeError(SECRET);
    const out = safeError({ type: 'TypeError', message: SECRET, raw });
    expect(out.name).toBe('TypeError');
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});
