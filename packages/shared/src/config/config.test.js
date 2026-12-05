import { describe, expect, it } from 'vitest';
import { mongoUriProblem, publicUrlProblem, redisUrlProblem } from './index.js';

describe('production MongoDB', () => {
  it.each([
    'mongodb+srv://api:s3cret@cluster.example.test/proofwork',
    'mongodb://api:s3cret@a.example.test:27017,b.example.test:27017/db?replicaSet=rs0&tls=true',
    'mongodb://api:s3cret@db.example.test/db?SSL=true',
    'mongodb://api:s3cret@localhost:27017/db?replicaSet=rs0',
    'mongodb://api:s3%40c%3Aret@127.0.0.1/db',
    'mongodb+srv://api:s3cret@cluster.example.test/db?retryWrites=true&w=majority',
  ])('accepts %s', (uri) => {
    expect(mongoUriProblem(uri)).toBeNull();
  });

  it.each([
    ['no credentials', 'mongodb://localhost:27017/db', /password/],
    ['a user only', 'mongodb+srv://api@cluster.example.test/db', /password/],
    ['no TLS', 'mongodb://api:s3cret@db.example.test/db', /TLS/],
    ['TLS turned off on SRV', 'mongodb+srv://api:s3cret@c.example.test/db?tls=false', /TLS/],
    ['one remote host of two', 'mongodb://api:s3cret@localhost,db.example.test/db', /TLS/],
    ['unchecked certificates', 'mongodb+srv://a:s3cret@c.example.test/db?tlsInsecure=true', /cert/],
    ['unacknowledged writes', 'mongodb+srv://a:s3cret@c.example.test/db?w=0', /durability/],
    ['one-node writes', 'mongodb+srv://a:s3cret@c.example.test/db?W=1', /durability/],
    ['no journal', 'mongodb+srv://a:s3cret@c.example.test/db?journal=false', /durability/],
    ['not a connection string', 's3cret', /valid/],
  ])('refuses %s without repeating it', (_name, uri, problem) => {
    expect(mongoUriProblem(uri)).toMatch(problem);
    expect(mongoUriProblem(uri)).not.toContain('s3cret');
  });
});

describe('production Redis', () => {
  it('needs a password, and TLS away from this machine', () => {
    expect(redisUrlProblem('rediss://:s3cret@redis.example.test:6380')).toBeNull();
    expect(redisUrlProblem('redis://:s3cret@127.0.0.1:6379')).toBeNull();
    expect(redisUrlProblem('redis://:s3cret@[::1]:6379')).toBeNull();
    expect(redisUrlProblem('rediss://redis.example.test')).toMatch(/password/);
    expect(redisUrlProblem('redis://:s3cret@redis.example.test')).toMatch(/TLS/);
    expect(redisUrlProblem('redis://:proofwork-local-dev@localhost')).toMatch(/development/);
  });
});

describe('production public URL', () => {
  it('is an https origin somewhere else', () => {
    expect(publicUrlProblem('https://app.example.test')).toBeNull();
    expect(publicUrlProblem('http://app.example.test')).toMatch(/https/);
    expect(publicUrlProblem('https://localhost')).toMatch(/this machine/);
    expect(publicUrlProblem('https://app.example.test/')).toMatch(/origin/);
    expect(publicUrlProblem('https://app.example.test/app')).toMatch(/origin/);
  });
});
