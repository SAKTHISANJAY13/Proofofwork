import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import pino from 'pino';
import { z } from 'zod';
import { requestId } from './requestId.js';
import { errorHandler } from './errorHandler.js';
import { AppError } from '../lib/AppError.js';
import { buildTestApp } from '../test/helpers.js';

const logger = pino({ level: 'silent' });

/** Minimal app with throwaway routes that raise each kind of error. */
function errorApp() {
  const app = express();
  app.use(requestId());
  app.use(express.json({ limit: '1kb' }));
  app.get('/app-error', () => {
    throw new AppError('CONFLICT', 409, 'Already exists', { field: 'slug' });
  });
  app.get('/async-error', async () => {
    throw new Error('database password is hunter2'); // internal detail that must not leak
  });
  app.get('/zod-error', () => {
    z.object({ email: z.email() }).parse({ email: 'nope' });
  });
  app.post('/echo', (req, res) => res.json(req.body));
  app.use(errorHandler(logger));
  return app;
}

describe('errorHandler', () => {
  it('maps AppError to its status and standard format', async () => {
    const res = await request(errorApp()).get('/app-error');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'Already exists',
        details: { field: 'slug' },
        requestId: expect.any(String),
      },
    });
  });

  it('turns unexpected async errors into a generic 500 without leaking internals', async () => {
    const res = await request(errorApp()).get('/async-error');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(res.body.error.stack).toBeUndefined();
  });

  it('maps zod errors to 400 VALIDATION_ERROR with paths', async () => {
    const res = await request(errorApp()).get('/zod-error');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].path).toBe('email');
  });

  it('maps malformed JSON to 400 INVALID_JSON', async () => {
    const res = await request(errorApp())
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('maps oversized bodies to 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await request(errorApp())
      .post('/echo')
      .send({ big: 'x'.repeat(2048) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('notFound', () => {
  it('returns 404 NOT_FOUND in the standard format for unknown routes', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', requestId: expect.any(String) });
  });
});

describe('requestId', () => {
  it('reuses a well-formed incoming X-Request-Id', async () => {
    const res = await request(errorApp()).get('/app-error').set('X-Request-Id', 'abc12345-trace');
    expect(res.headers['x-request-id']).toBe('abc12345-trace');
    expect(res.body.error.requestId).toBe('abc12345-trace');
  });

  it('replaces a malformed incoming X-Request-Id', async () => {
    const res = await request(errorApp()).get('/app-error').set('X-Request-Id', '<script>');
    expect(res.headers['x-request-id']).not.toBe('<script>');
  });
});
