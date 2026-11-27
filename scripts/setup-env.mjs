/**
 * Create local .env files from the committed templates, filling in freshly generated
 * secrets. Existing .env files are NEVER overwritten.
 *
 *   npm run setup:env
 *
 * backend/.env and worker/.env receive the SAME JOB_PAYLOAD_KEY (the worker decrypts
 * what the API encrypts). Secret values are never printed.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { root: { type: 'string', default: process.cwd() } } });
const root = values.root;

const secret = () => randomBytes(48).toString('base64url');
const jobPayloadKey = randomBytes(32).toString('base64');
const fills = {
  JWT_ACCESS_SECRET: secret,
  CSRF_SECRET: secret,
  TOKEN_HMAC_SECRET: secret,
  JOB_PAYLOAD_KEY: () => jobPayloadKey,
};

/* eslint-disable no-console */
for (const app of ['backend', 'worker', 'frontend']) {
  const target = join(root, app, '.env');
  if (existsSync(target)) {
    console.log(`${app}/.env exists, left unchanged`);
    continue;
  }
  const template = readFileSync(join(root, app, '.env.example'), 'utf8');
  const filled = template.replace(/^([A-Z_]+)=$/gm, (line, key) =>
    fills[key] ? `${key}=${fills[key]()}` : line,
  );
  writeFileSync(target, filled, { mode: 0o600 });
  console.log(`${app}/.env created${filled !== template ? ' (secrets generated)' : ''}`);
}
