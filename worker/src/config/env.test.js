import { describe, it, expect } from 'vitest';
import { parseEnv } from './env.js';

const jobsEnv = {
  NODE_ENV: 'development',
  REDIS_URL: 'redis://:pw@localhost:6379',
  MONGODB_URI: 'mongodb://localhost:27017/proofwork?replicaSet=rs0',
  JOB_PAYLOAD_KEY: Buffer.alloc(32, 7).toString('base64'),
  APP_BASE_URL: 'http://localhost:5173',
};

describe('worker parseEnv', () => {
  it('defaults to both roles', () => {
    expect(parseEnv(jobsEnv).WORKER_ROLES).toEqual(['execution', 'jobs']);
  });

  it('parses, trims and de-duplicates roles', () => {
    expect(parseEnv({ ...jobsEnv, WORKER_ROLES: ' jobs, jobs ' }).WORKER_ROLES).toEqual(['jobs']);
  });

  it('sweeps every 15 s unless told otherwise, within bounds', () => {
    expect(parseEnv(jobsEnv).SWEEP_INTERVAL_MS).toBe(15_000);
    expect(parseEnv({ ...jobsEnv, SWEEP_INTERVAL_MS: '1000' }).SWEEP_INTERVAL_MS).toBe(1000);
    for (const bad of ['0', '999', '600001', '1.5', 'often', '']) {
      expect(() => parseEnv({ ...jobsEnv, SWEEP_INTERVAL_MS: bad })).toThrow(/SWEEP_INTERVAL_MS/);
    }
  });

  it('rejects unknown roles', () => {
    expect(() => parseEnv({ ...jobsEnv, WORKER_ROLES: 'execution,api' })).toThrow(/WORKER_ROLES/);
  });

  it('rejects an empty role list', () => {
    expect(() => parseEnv({ NODE_ENV: 'development', WORKER_ROLES: ' , ' })).toThrow(
      /WORKER_ROLES/,
    );
  });

  it('rejects a non-redis REDIS_URL', () => {
    expect(() => parseEnv({ ...jobsEnv, REDIS_URL: 'http://localhost:6379' })).toThrow(/REDIS_URL/);
  });

  it('requires Redis, MongoDB, the payload key and base URL for the jobs role', () => {
    for (const key of Object.keys(jobsEnv).filter((k) => k !== 'NODE_ENV')) {
      const { [key]: _omit, ...rest } = jobsEnv;
      expect(() => parseEnv({ ...rest, WORKER_ROLES: 'jobs' })).toThrow(new RegExp(key));
    }
  });

  it('the execution role alone needs none of the email settings (least privilege)', () => {
    const env = parseEnv({ NODE_ENV: 'development', WORKER_ROLES: 'execution' });
    expect(env.WORKER_ROLES).toEqual(['execution']);
  });

  it('refuses a transport it doesn’t have, and never defaults to one in production', () => {
    for (const EMAIL_TRANSPORT of ['smtp', 'resend', '']) {
      expect(() => parseEnv({ ...jobsEnv, EMAIL_TRANSPORT })).toThrow(/EMAIL_TRANSPORT/);
    }
    const unset = { ...jobsEnv, NODE_ENV: 'production', EMAIL_TRANSPORT: undefined };
    expect(() => parseEnv(unset)).toThrow(/EMAIL_TRANSPORT/);
  });

  it('refuses the console email transport in production', () => {
    expect(() => parseEnv({ ...jobsEnv, NODE_ENV: 'production' })).toThrow(/EMAIL_TRANSPORT/);
  });

  const production = {
    ...jobsEnv,
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://worker:pw@cluster.example.test/proofwork',
    REDIS_URL: 'rediss://:pw@redis.example.test',
    APP_BASE_URL: 'https://app.example.test',
  };

  it('starts the jobs role in production with email turned off, without email settings', () => {
    const { JOB_PAYLOAD_KEY: _key, APP_BASE_URL: _url, ...rest } = production;
    expect(parseEnv({ ...rest, EMAIL_TRANSPORT: 'none' }).EMAIL_TRANSPORT).toBe('none');
  });

  it('starts an execution-only worker in production whatever the email setting', () => {
    const env = { NODE_ENV: 'production', WORKER_ROLES: 'execution' };
    expect(parseEnv(env).WORKER_ROLES).toEqual(['execution']);
  });

  it('has no default NODE_ENV: it must be said', () => {
    expect(() => parseEnv({ ...jobsEnv, NODE_ENV: undefined })).toThrow(/NODE_ENV/);
  });

  it('refuses unsafe production connections', () => {
    let message = '';
    try {
      // Loopback Redis with its own password is allowed, so give one that is not.
      parseEnv({ ...jobsEnv, NODE_ENV: 'production', REDIS_URL: 'redis://redis.internal:6379' });
    } catch (err) {
      message = err.message;
    }
    for (const name of ['MONGODB_URI', 'REDIS_URL', 'APP_BASE_URL']) {
      expect(message).toContain(name);
    }
  });
});
