import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../../app.js';
import { createFakeEmailQueue, silentLogger, testEnv } from '../../test/helpers.js';

const env = testEnv();

function appWith({
  state = 'connected',
  ping = true,
  redisState = 'connected',
  redisPing = true,
} = {}) {
  return createApp({
    env,
    logger: silentLogger,
    emailQueue: createFakeEmailQueue(),
    health: {
      getDbState: () => state,
      pingDb: async () => ping,
      getRedisState: () => redisState,
      pingRedis: async () => redisPing,
    },
  });
}

describe('GET /api/health', () => {
  it('returns 200 with ok status when MongoDB is connected', async () => {
    const res = await request(appWith()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'ok',
      services: { mongodb: 'connected', redis: 'connected' },
    });
    expect(res.body.data.uptimeSeconds).toBeTypeOf('number');
  });

  it('still returns 200 (liveness) but reports degraded when MongoDB is down', async () => {
    const res = await request(appWith({ state: 'disconnected', ping: false })).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'degraded',
      services: { mongodb: 'disconnected' },
    });
  });

  it('does not expose configuration or secrets', async () => {
    const res = await request(appWith()).get('/api/health');
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/mongodb:\/\//);
    expect(text).not.toMatch(/localhost/);
  });

  it('sets security headers and a request id', async () => {
    const res = await request(appWith()).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-request-id']).toBeTruthy();
  });
});

describe('GET /api/health/ready', () => {
  it('returns 200 when MongoDB answers a ping', async () => {
    const res = await request(appWith()).get('/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ready');
  });

  it('returns 503 when Redis is unreachable', async () => {
    const res = await request(appWith({ redisState: 'disconnected', redisPing: false })).get(
      '/api/health/ready',
    );
    expect(res.status).toBe(503);
    expect(res.body.error.details.services).toEqual({
      mongodb: 'connected',
      redis: 'disconnected',
    });
  });

  it('returns 503 in the standard error format when MongoDB is unreachable', async () => {
    const res = await request(appWith({ state: 'connecting', ping: false })).get(
      '/api/health/ready',
    );
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      details: { services: { mongodb: 'connecting', redis: 'connected' } },
    });
    expect(res.body.error.requestId).toBeTruthy();
  });
});

describe('CORS', () => {
  it('allows the configured frontend origin with credentials', async () => {
    const res = await request(appWith()).get('/api/health').set('Origin', env.FRONTEND_URL);
    expect(res.headers['access-control-allow-origin']).toBe(env.FRONTEND_URL);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('does not allow other origins', async () => {
    const res = await request(appWith()).get('/api/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });
});
