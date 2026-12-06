/** `npm run test:scripts`. No real process is started: spawn and the process are fakes. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it, mock } from 'node:test';
import { LauncherError, STOP_GRACE_MS, buildPlan, launch } from './launcher.mjs';

const BASE = { NODE_ENV: 'production', MONGODB_URI: 'x' };

describe('buildPlan', () => {
  it('starts the API and a jobs-only worker', () => {
    const [api, worker] = buildPlan(BASE);
    assert.equal(api.name, 'api');
    assert.deepEqual(api.args, ['backend/src/server.js']);
    assert.equal(worker.name, 'worker');
    assert.deepEqual(worker.args, ['worker/src/index.js']);
    assert.equal(worker.env.WORKER_ROLES, 'jobs');
    assert.equal(api.env.WORKER_ROLES, 'jobs');
  });

  it('maps the host-assigned PORT to API_PORT, but an explicit API_PORT wins', () => {
    assert.equal(buildPlan({ ...BASE, PORT: '10000' })[0].env.API_PORT, '10000');
    assert.equal(buildPlan({ ...BASE, PORT: '10000', API_PORT: '4000' })[0].env.API_PORT, '4000');
    assert.equal(buildPlan(BASE)[0].env.API_PORT, undefined);
  });

  for (const roles of [
    'execution',
    'execution,jobs',
    'jobs,execution',
    'jobs,jobs',
    ' execution ',
  ]) {
    it(`refuses WORKER_ROLES=${roles}`, () => {
      assert.throws(() => buildPlan({ ...BASE, WORKER_ROLES: roles }), LauncherError);
    });
  }

  it('accepts WORKER_ROLES=jobs', () => {
    assert.doesNotThrow(() => buildPlan({ ...BASE, WORKER_ROLES: 'jobs' }));
  });

  for (const key of ['SANDBOX_IMAGE', 'SANDBOX_DOCKER_SOCKET', 'SANDBOX_ANYTHING']) {
    it(`refuses ${key}, and never prints its value`, () => {
      assert.throws(
        () => buildPlan({ ...BASE, [key]: 'secret-value-123' }),
        (err) =>
          err instanceof LauncherError &&
          err.message.includes(key) &&
          !err.message.includes('secret-value-123'),
      );
    });
  }

  it('ignores an empty sandbox setting', () => {
    assert.doesNotThrow(() => buildPlan({ ...BASE, SANDBOX_IMAGE: '' }));
  });
});

/** A fake process and fake children. */
function harness(env = BASE) {
  const children = [];
  const spawn = mock.fn((_node, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      args,
      options,
      kill: mock.fn(),
      die(code, signal = null) {
        child.emit('exit', code, signal);
      },
    });
    children.push(child);
    return child;
  });
  const proc = Object.assign(new EventEmitter(), {
    execPath: '/node',
    exit: mock.fn(),
    stdout: { write: mock.fn() },
    stderr: { write: mock.fn() },
  });
  const timers = [];
  const setTimer = mock.fn((fn, ms) => {
    const timer = { fn, ms, unref() {} };
    timers.push(timer);
    return timer;
  });
  const done = launch({ env, spawn, proc, log() {}, setTimer, clearTimer() {}, cwd: '/app' });
  return { children, proc, timers, done, spawn };
}
const killed = (child, signal) => child.kill.mock.calls.some((c) => c.arguments[0] === signal);
const exits = (proc) => proc.exit.mock.calls.map((c) => c.arguments[0]);

describe('launch', () => {
  it('starts both processes in /app with inherited output', () => {
    const { children, spawn } = harness();
    assert.equal(spawn.mock.callCount(), 2);
    assert.deepEqual(
      children.map((c) => c.args),
      [['backend/src/server.js'], ['worker/src/index.js']],
    );
    for (const child of children) {
      assert.equal(child.options.cwd, '/app');
      assert.equal(child.options.stdio, 'inherit');
    }
    assert.equal(children[1].options.env.WORKER_ROLES, 'jobs');
  });

  it('refuses to start anything when configuration is wrong', async () => {
    const { spawn, proc, done } = harness({ ...BASE, WORKER_ROLES: 'execution' });
    assert.equal(await done, 1);
    assert.equal(spawn.mock.callCount(), 0);
    assert.deepEqual(exits(proc), [1]);
    assert.match(proc.stderr.write.mock.calls[0].arguments[0], /WORKER_ROLES/);
  });

  for (const signal of ['SIGTERM', 'SIGINT']) {
    it(`forwards ${signal} to both and exits 0 once both have stopped`, async () => {
      const { children, proc, done } = harness();
      proc.emit(signal);
      for (const child of children) assert.ok(killed(child, 'SIGTERM'));
      children[0].die(0);
      assert.deepEqual(exits(proc), []); // still waiting for the other
      children[1].die(0);
      assert.equal(await done, 0);
      assert.deepEqual(exits(proc), [0]);
    });
  }

  it('stops the worker and exits non-zero when the API dies on its own', async () => {
    const { children, proc, done } = harness();
    children[0].die(1);
    assert.ok(killed(children[1], 'SIGTERM'));
    children[1].die(0);
    assert.equal(await done, 1);
    assert.deepEqual(exits(proc), [1]);
  });

  it('treats a clean exit by itself as a failure too', async () => {
    const { children, done } = harness();
    children[1].die(0);
    assert.ok(killed(children[0], 'SIGTERM'));
    children[0].die(0);
    assert.equal(await done, 1);
  });

  it('kills a process that ignores the stop signal after the grace period', async () => {
    const { children, proc, timers, done } = harness();
    proc.emit('SIGTERM');
    assert.equal(timers[0].ms, STOP_GRACE_MS);
    children[0].die(0);
    timers[0].fn();
    assert.ok(killed(children[1], 'SIGKILL'));
    children[1].die(null, 'SIGKILL');
    assert.equal(await done, 1);
  });

  it('stops everything when a process cannot be started', async () => {
    const { children, done } = harness();
    children[0].emit('error', new Error('spawn failed'));
    assert.ok(killed(children[1], 'SIGTERM'));
    children[1].die(0);
    assert.equal(await done, 1);
  });

  it('exits once, even if signals repeat', async () => {
    const { children, proc, done } = harness();
    proc.emit('SIGTERM');
    proc.emit('SIGTERM');
    proc.emit('SIGINT');
    assert.equal(children[0].kill.mock.callCount(), 1);
    for (const child of children) child.die(0);
    await done;
    assert.equal(proc.exit.mock.callCount(), 1);
  });
});
