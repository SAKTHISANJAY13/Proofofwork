/**
 * The checks CI runs, in one place, so a laptop and GitHub Actions run the same
 * commands (.github/workflows/ci.yml only calls this).
 *
 *   npm run ci                 # lint, format, unit, integration, build, audit
 *   npm run ci -- e2e          # only the named checks
 *   npm run ci -- all          # everything that needs no sandbox
 *
 * Every check ends the run listed as PASS, FAIL or NOT RUN. A check that was asked
 * for and can't run is a failure, not a skip.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { connect } from 'node:net';

/* eslint-disable no-console */
const npm = (...args) => ['npm', args];

const CHECKS = [
  { name: 'lint', command: npm('run', 'lint') },
  { name: 'format', command: npm('run', 'format:check') },
  { name: 'unit', command: npm('test') },
  { name: 'scripts', command: npm('run', 'test:scripts') },
  {
    name: 'integration',
    command: npm('run', 'test:integration'),
    ports: { 6380: 'docker compose --profile test up -d --wait redis-test' },
  },
  { name: 'build', command: npm('run', 'build', '-w', 'frontend') },
  // Needs the npm registry.
  { name: 'audit', command: npm('audit') },
  {
    name: 'e2e',
    command: npm('run', 'test:e2e', '--', '--forbid-only'),
    ports: { 27017: 'npm run infra:up', 6379: 'npm run infra:up' },
    files: { 'backend/.env': 'npm run setup:env', 'worker/.env': 'npm run setup:env' },
    optIn: true,
  },
];

/** These need the gVisor VM (docs/execution-security.md), which CI does not have. */
const SANDBOX_ONLY = ['sandbox:verify', 'test:exec', 'test:e2e:exec'];

const listening = (port) =>
  new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const done = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(2000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

async function missing({ ports = {}, files = {} }) {
  for (const [file, fix] of Object.entries(files)) {
    if (!existsSync(file)) return `${file} is missing: ${fix}`;
  }
  for (const [port, fix] of Object.entries(ports)) {
    if (!(await listening(Number(port)))) return `nothing on port ${port}: ${fix}`;
  }
  return null;
}

const asked = process.argv.slice(2);
const names = CHECKS.map((check) => check.name);
const unknown = asked.filter((name) => name !== 'all' && !names.includes(name));
if (unknown.length) {
  console.error(`Unknown check: ${unknown.join(', ')}. Choose from: ${names.join(', ')}, all`);
  process.exit(2);
}
const selected = (check) => {
  if (asked.includes('all')) return true;
  return asked.length ? asked.includes(check.name) : !check.optIn;
};

// CI=true makes the test runners refuse `.only`. AI stays off whatever a local .env
// says: no check may make a paid call.
const env = { ...process.env, CI: 'true', AI_INSIGHTS_ENABLED: 'false', ANTHROPIC_API_KEY: '' };

const results = [];
for (const check of CHECKS) {
  if (!selected(check)) {
    results.push([check.name, 'NOT RUN', 'not selected']);
    continue;
  }
  console.log(`\n=== ${check.name} ===`);
  const problem = await missing(check);
  if (problem) {
    results.push([check.name, 'FAIL', `could not run, ${problem}`]);
    continue;
  }
  const started = Date.now();
  const [file, args] = check.command;
  const { status } = spawnSync(file, args, { stdio: 'inherit', env });
  const seconds = `${Math.round((Date.now() - started) / 1000)}s`;
  results.push([check.name, status === 0 ? 'PASS' : 'FAIL', seconds]);
}
for (const name of SANDBOX_ONLY) {
  results.push([name, 'NOT RUN', 'needs the sandbox VM; run it locally']);
}

console.log('\n=== summary ===');
for (const [name, result, note] of results) {
  console.log(`${result.padEnd(8)} ${name.padEnd(15)} ${note}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map(([name, result, note]) => `| ${name} | ${result} | ${note} |`);
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `| Check | Result | Note |\n|---|---|---|\n${rows.join('\n')}\n`,
  );
}
process.exit(results.some(([, result]) => result === 'FAIL') ? 1 : 0);
