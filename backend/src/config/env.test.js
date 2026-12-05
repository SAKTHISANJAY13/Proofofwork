import { describe, it, expect } from 'vitest';
import { parseEnv } from './env.js';

const valid = {
  NODE_ENV: 'development',
  FRONTEND_URL: 'http://localhost:5173',
  MONGODB_URI: 'mongodb://localhost:27017/proofwork?replicaSet=rs0',
  REDIS_URL: 'redis://:pw@localhost:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  CSRF_SECRET: 'b'.repeat(40),
  TOKEN_HMAC_SECRET: 'c'.repeat(40),
  JOB_PAYLOAD_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('parseEnv', () => {
  it('applies defaults for optional values', () => {
    const env = parseEnv(valid);
    expect(env).toMatchObject({ LOG_LEVEL: 'info', API_PORT: 4000 });
  });

  it('has no default NODE_ENV: it must be said', () => {
    for (const value of [undefined, '', 'prod']) {
      expect(() => parseEnv({ ...valid, NODE_ENV: value })).toThrow(/NODE_ENV/);
    }
  });

  it('coerces API_PORT from string', () => {
    expect(parseEnv({ ...valid, API_PORT: '5050' }).API_PORT).toBe(5050);
  });

  it('rejects a missing MONGODB_URI and names the variable', () => {
    expect(() => parseEnv({ FRONTEND_URL: valid.FRONTEND_URL })).toThrow(/MONGODB_URI/);
  });

  it('rejects a non-mongodb URI scheme', () => {
    expect(() => parseEnv({ ...valid, MONGODB_URI: 'postgres://x' })).toThrow(/MONGODB_URI/);
  });

  it('rejects an invalid FRONTEND_URL', () => {
    expect(() => parseEnv({ ...valid, FRONTEND_URL: 'not a url' })).toThrow(/FRONTEND_URL/);
  });

  it('requires every auth secret and the Redis URL', () => {
    for (const key of [
      'JWT_ACCESS_SECRET',
      'CSRF_SECRET',
      'TOKEN_HMAC_SECRET',
      'JOB_PAYLOAD_KEY',
      'REDIS_URL',
    ]) {
      const { [key]: _omit, ...rest } = valid;
      expect(() => parseEnv(rest)).toThrow(new RegExp(key));
    }
  });

  it('rejects a short JWT_ACCESS_SECRET', () => {
    expect(() => parseEnv({ ...valid, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('rejects a JOB_PAYLOAD_KEY that is not 32 bytes', () => {
    const key = Buffer.alloc(16).toString('base64');
    expect(() => parseEnv({ ...valid, JOB_PAYLOAD_KEY: key })).toThrow(/JOB_PAYLOAD_KEY/);
  });

  it('rejects reusing one secret for two purposes', () => {
    expect(() => parseEnv({ ...valid, CSRF_SECRET: valid.JWT_ACCESS_SECRET })).toThrow(/different/);
  });

  it('TRUST_PROXY must be a hop count (0–10), never "true" (trust everyone)', () => {
    expect(parseEnv(valid).TRUST_PROXY).toBe(0);
    expect(parseEnv({ ...valid, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    for (const bad of ['true', 'loopback', '-1', '11']) {
      expect(() => parseEnv({ ...valid, TRUST_PROXY: bad }), bad).toThrow(/TRUST_PROXY/);
    }
  });

  const production = {
    ...valid,
    NODE_ENV: 'production',
    COOKIE_SECURE: 'true',
    TRUST_PROXY: '1',
    FRONTEND_URL: 'https://app.example.test',
    MONGODB_URI: 'mongodb+srv://api:MongoS3cret@cluster.example.test/proofwork',
    REDIS_URL: 'rediss://:RedisS3cret@redis.example.test:6380',
  };

  it('takes email as undeliverable in production unless told otherwise', () => {
    expect(parseEnv(production).EMAIL_DELIVERY).toBe('disabled');
    expect(parseEnv(valid).EMAIL_DELIVERY).toBe('enabled');
    expect(parseEnv({ ...production, EMAIL_DELIVERY: 'enabled' }).EMAIL_DELIVERY).toBe('enabled');
  });

  it('accepts a complete production configuration', () => {
    expect(parseEnv(production)).toMatchObject({ NODE_ENV: 'production', COOKIE_SECURE: true });
  });

  it.each([
    ['COOKIE_SECURE', { COOKIE_SECURE: 'false' }],
    ['TRUST_PROXY', { TRUST_PROXY: '0' }],
    ['FRONTEND_URL', { FRONTEND_URL: 'http://app.example.test' }],
    ['FRONTEND_URL', { FRONTEND_URL: valid.FRONTEND_URL }],
    ['MONGODB_URI', { MONGODB_URI: valid.MONGODB_URI }],
    ['MONGODB_URI', { MONGODB_URI: 'mongodb://api:MongoS3cret@db.example.test/proofwork' }],
    ['REDIS_URL', { REDIS_URL: 'rediss://redis.example.test' }],
    ['REDIS_URL', { REDIS_URL: 'redis://:RedisS3cret@redis.example.test' }],
    ['NODE_TLS_REJECT_UNAUTHORIZED', { NODE_TLS_REJECT_UNAUTHORIZED: '0' }],
  ])('refuses production with an unsafe %s, without printing secrets', (name, over) => {
    let message = '';
    try {
      parseEnv({ ...production, ...over });
    } catch (err) {
      message = err.message;
    }
    expect(message).toContain(name);
    expect(message).not.toMatch(/S3cret/);
  });

  it('leaves development as it was', () => {
    expect(() => parseEnv(valid)).not.toThrow();
  });

  it('never includes secret values in the error message', () => {
    const secret = 'mongodb-but-wrong://user:SuperSecretPassword@host';
    expect(() => parseEnv({ ...valid, MONGODB_URI: secret })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('SuperSecretPassword') }),
    );
  });
});
