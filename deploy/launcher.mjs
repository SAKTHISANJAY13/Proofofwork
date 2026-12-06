/**
 * Starts the API and the jobs worker in one container, for hosts that give a free plan
 * one web service and no background workers (docs/hosted-demo.md).
 *
 * What it guarantees, and why:
 *   - The worker always runs with `WORKER_ROLES=jobs`. The execution role is never
 *     started here, and any sandbox setting is a hard error: hosted code execution is
 *     off by decision, and student code runs only in the local VM (hard rule 1).
 *   - Either process dying takes the other down and the container exits non-zero, so
 *     the host restarts both together rather than leaving half a service running.
 *   - A stop signal is forwarded to both and waited for; a process that ignores it is
 *     killed after a limit, so the container never hangs past the host's own deadline.
 *
 * It only runs the two fixed commands below. It reads no request, student or user data.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const STOP_GRACE_MS = 20_000;

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export class LauncherError extends Error {}

/**
 * The environment each process gets, or a LauncherError saying what is wrong.
 * Pure, so every refusal is testable.
 */
export function buildPlan(env) {
  const sandbox = Object.keys(env).filter((key) => key.startsWith('SANDBOX_') && env[key] !== '');
  if (sandbox.length > 0) {
    throw new LauncherError(
      `Refusing to start: ${sandbox.join(', ')} set. Code execution is not available when hosted.`,
    );
  }
  const roles = (env.WORKER_ROLES ?? 'jobs')
    .split(',')
    .map((role) => role.trim())
    .filter(Boolean);
  if (roles.length !== 1 || roles[0] !== 'jobs') {
    throw new LauncherError(
      'Refusing to start: WORKER_ROLES must be unset or "jobs". The execution role never runs hosted.',
    );
  }
  // Render (and most hosts) announce the port as PORT; the API reads API_PORT.
  const apiPort = env.API_PORT || env.PORT;
  const shared = { ...env, WORKER_ROLES: 'jobs' };
  const api = apiPort ? { ...shared, API_PORT: apiPort } : shared;
  return [
    { name: 'api', args: ['backend/src/server.js'], env: api },
    { name: 'worker', args: ['worker/src/index.js'], env: shared },
  ];
}

/**
 * Runs the plan. Everything outside the program is injected so the tests never start a
 * real process: `spawn`, `proc` (signals and exit), `log`, and the timers.
 * Resolves with the exit code (also passed to `proc.exit`).
 */
export function launch({
  env = process.env,
  spawn = nodeSpawn,
  proc = process,
  log = (line) => proc.stdout.write(`${line}\n`),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  cwd = ROOT,
} = {}) {
  let plan;
  try {
    plan = buildPlan(env);
  } catch (err) {
    if (!(err instanceof LauncherError)) throw err;
    proc.stderr.write(`${err.message}\n`);
    proc.exit(1);
    return Promise.resolve(1);
  }

  return new Promise((resolve) => {
    const running = new Map();
    let stopping = null; // { reason, code }
    let killTimer = null;
    let finished = false;

    const finish = (code) => {
      if (finished) return;
      finished = true;
      if (killTimer) clearTimer(killTimer);
      resolve(code);
      proc.exit(code);
    };

    const stop = (reason, code) => {
      if (stopping) return;
      stopping = { reason, code };
      log(`launcher: stopping (${reason})`);
      for (const child of running.values()) child.kill('SIGTERM');
      killTimer = setTimer(() => {
        log('launcher: a process ignored the stop signal; killing it');
        for (const child of running.values()) child.kill('SIGKILL');
        stopping.code ||= 1;
      }, STOP_GRACE_MS);
      killTimer.unref?.();
    };

    for (const { name, args, env: childEnv } of plan) {
      const child = spawn(proc.execPath, args, { cwd, env: childEnv, stdio: 'inherit' });
      running.set(name, child);
      child.on('error', () => {
        running.delete(name);
        stop(`${name} could not start`, 1);
        if (running.size === 0) finish(stopping.code);
      });
      child.on('exit', (code, signal) => {
        running.delete(name);
        // Dying by itself, for any reason, is a failure: the host must restart both.
        if (!stopping) stop(`${name} exited (${signal ?? code})`, 1);
        else if (code !== 0 && signal !== 'SIGTERM') stopping.code ||= 1;
        if (running.size === 0) finish(stopping.code);
      });
    }

    for (const signal of ['SIGTERM', 'SIGINT']) proc.on(signal, () => stop(signal, 0));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await launch();
