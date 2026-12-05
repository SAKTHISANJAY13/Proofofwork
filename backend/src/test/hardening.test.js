/** Phase 15 hardening: what responses may be cached and what errors may be logged. */
import { Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { User } from '@proofwork/shared/models';
import { createLogger } from '../config/logger.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { buildTestApp, connectTestDb, disconnectTestDb, seedUser } from './helpers.js';

const SECRET = 'duplicate-person@example.test';
let logs = '';
const destination = new Writable({
  write(chunk, _encoding, done) {
    logs += chunk;
    done();
  },
});

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

describe('private responses are not stored', () => {
  it('says no-store on account, profile and organization routes, errors included', async () => {
    const ctx = buildTestApp();
    const { client: student } = await seedUser(ctx, { email: 's@example.com', role: 'STUDENT' });
    const { client: employer } = await seedUser(ctx, { email: 'e@example.com' });
    const responses = [
      await student.get('/api/auth/me'),
      await student.get('/api/auth/csrf'),
      await student.get('/api/students/me'),
      await student.get('/api/skills'),
      await employer.get('/api/organizations/me'),
      await student.get('/api/organizations/me'), // 403
      await student.get('/api/nothing-here'), // 404
      await student.post('/api/auth/logout', {}, { csrf: false }), // 403 CSRF
      await request(ctx.app).get('/api/auth/me'), // 401
    ];
    for (const res of responses) {
      expect(res.headers['cache-control'], `${res.req.path} ${res.status}`).toBe('no-store');
    }
  });
});

describe('errors are logged without their contents', () => {
  const failingApp = (logger) => {
    const app = express();
    app.get('/duplicate', async () => {
      const taken = { email: SECRET, passwordHash: 'x', fullName: 'Ab', role: 'STUDENT' };
      await User.create(taken);
      await User.create(taken);
    });
    app.get('/invalid', async () => {
      await User.findById(SECRET);
    });
    app.use(errorHandler(logger));
    return app;
  };

  it.each([
    ['/duplicate', /11000/],
    ['/invalid', /CastError/],
  ])('%s: names the failure, not the value', async (path, kind) => {
    logs = '';
    const res = await request(failingApp(createLogger({ destination }))).get(path);
    expect(res.status).toBe(500);
    expect(logs).toMatch(kind);
    expect(logs).toContain('Unhandled error');
    expect(logs).not.toContain(SECRET);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });

  it('keeps a message out when an error is logged any other way', () => {
    logs = '';
    const logger = createLogger({ destination });
    const err = new Error(SECRET);
    logger.warn({ err }, 'a');
    logger.child({ part: 'x' }).error(err, 'b');
    logger.warn({ err: err.message }, 'c');
    expect(logs).not.toContain(SECRET);
  });
});
