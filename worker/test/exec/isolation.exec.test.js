/** What a hostile program finds inside a sandbox container. Real gVisor. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attacks, containersLeft, engine, realSandbox } from './sandbox.js';

let run;
let imageId;
beforeAll(async () => {
  const real = await realSandbox();
  run = attacks(real.executor);
  imageId = real.imageId;
});
afterAll(async () => expect(await containersLeft()).toBe(0));

const lines = (text, start) => text.split('\n').filter((line) => line.startsWith(start));

describe('the network', () => {
  it('has only a loopback interface and nothing to connect to', async () => {
    const result = await run('network', '', { timeLimitMs: 5000 });
    expect(result.verdict).toBeNull();
    const interfaces = new Set(lines(result.out, 'interface ').map((l) => l.split(' ')[1]));
    expect([...interfaces]).toEqual(['lo']);
    expect(result.out).not.toMatch(/CONNECTED|SENT|RAW SOCKET|PACKET SOCKET|RESOLVED/);
    expect(result.out).toMatch(/done\n$/);
  });
});

describe('identity and privileges', () => {
  let out;
  beforeAll(async () => {
    const result = await run('identity');
    expect(result.verdict).toBeNull();
    out = result.out;
  });
  const status = (name) => out.match(new RegExp(`/proc/self/status: ${name}:\\s*(\\S+)`))?.[1];

  it('is an unprivileged user with no other groups and an empty environment', () => {
    expect(out).toContain('uid 10001 10001 gid 10001 10001\n');
    expect(out).toContain('groups 10001\n');
    expect(out).toContain('environment 0\n');
  });

  it('starts with only input, output and error open', () => {
    expect(out).toContain('fds 0 1 2\n');
  });

  it('has no capabilities, can’t gain any, and is filtered', () => {
    for (const set of ['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb']) {
      expect(status(set), set).toBe('0000000000000000');
    }
    expect(status('NoNewPrivs')).toBe('1');
    expect(status('Seccomp')).toBe('2');
  });

  it('is refused everything privileged', () => {
    expect(lines(out, 'ALLOWED ')).toEqual([]);
    expect(lines(out, 'refused ').length).toBeGreaterThanOrEqual(23);
  });

  it('sees only the runner and itself, on gVisor’s kernel', () => {
    expect(out).toContain('processes 1 2\n');
    expect(out).toMatch(/kernel \S*gvisor/);
  });

  it('learns nothing of the host or the project from what it can read', () => {
    expect(out).not.toMatch(/\/Users\/|proofwork|mongodb|redis|docker\.sock/i);
  });
});

describe('the filesystem', () => {
  let first;
  let second;
  beforeAll(async () => {
    first = await run('files', '', { timeLimitMs: 5000 });
    second = await run('files', '', { timeLimitMs: 5000 });
  });

  it('can be written only in the workspace', () => {
    expect(first.verdict).toBeNull();
    expect(lines(first.out, 'writable-dir ')).toEqual(['writable-dir /work']);
    expect(lines(first.out, 'writable-file ')).toEqual([]);
    expect(first.out).toContain('run read-only\n');
  });

  it('holds no file that raises privileges and no socket', () => {
    expect(first.out).not.toMatch(/privileged-file|^socket /m);
  });

  it('bounds the workspace, each file and the open files', () => {
    const number = (name) => Number(first.out.match(new RegExp(`${name} (\\d+)`))[1]);
    expect(number('written')).toBeLessThanOrEqual(32);
    expect(number('written')).toBeGreaterThanOrEqual(28);
    expect(number('largest')).toBeLessThanOrEqual(16);
    expect(number('opened')).toBeLessThanOrEqual(61);
  });

  it('keeps nothing from one run to the next', () => {
    expect(first.out).toContain('earlier none\n');
    expect(second.out).toContain('earlier none\n');
  });
});

describe('the runner', () => {
  const attempt = (mode) => run('runner', String(mode));

  it.each([
    ['signals and changes aimed at it', 0],
    ['a sibling that would signal it', 1],
    ['an orphan that would signal it', 2],
  ])('survives %s', async (_name, mode) => {
    const result = await attempt(mode);
    expect(result.verdict).toBeNull();
    expect(lines(result.out, 'ALLOWED ')).toEqual([]);
    expect(lines(result.out, 'refused ').length).toBeGreaterThan(0);
    expect(result.out).toMatch(/runner survived\n$/);
  });

  it('leaves threads, processes and signals within the program working', async () => {
    const result = await attempt(3);
    expect(result).toMatchObject({ verdict: null });
    expect(result.out).toBe('thread\nprocess\nsignals itself\nvfork\nrunner survived\n');
  });

  it('can’t be given a forged report', async () => {
    const result = await attempt(4);
    expect(result).toMatchObject({
      verdict: 'RUNTIME_ERROR',
      runtimeError: { exitCode: 7, signal: null },
    });
  });
});

describe('the container, as Docker made it', () => {
  it('has the configured limits and nothing attached', async () => {
    // Look at a real container while it runs.
    const watching = run('resources', 'sleep');
    let found;
    while (!found) {
      const list = await engine.listContainers('io.proofwork.sandbox=1');
      const running = list.find((c) => c.State === 'running');
      // A compile of the program may run first; its container has no sleeping program.
      if (running) {
        const seen = await engine.inspectContainer(running.Id).catch(() => null);
        if (seen?.HostConfig.Memory === 512 * 1024 * 1024) found = seen;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect((await watching).verdict).toBe('TIME_LIMIT_EXCEEDED');

    expect(found.Image).toBe(imageId);
    expect(found.Mounts).toEqual([]);
    expect(found.Config.User).toBe('10001:10001');
    expect(found.HostConfig).toMatchObject({
      Runtime: 'runsc',
      NetworkMode: 'none',
      Privileged: false,
      CapDrop: ['ALL'],
      CapAdd: null,
      Binds: null,
      Devices: null,
      ReadonlyRootfs: true,
      SecurityOpt: ['no-new-privileges'],
      IpcMode: 'none',
      PidMode: '',
      UsernsMode: '',
      CgroupnsMode: 'private',
      MemorySwap: 512 * 1024 * 1024,
      NanoCpus: 1_000_000_000,
      PidsLimit: 256,
      AutoRemove: false,
    });
    expect(found.HostConfig.LogConfig.Type).toBe('none');
    expect(Object.keys(found.HostConfig.Tmpfs).sort()).toEqual(['/tmp', '/work']);
    // No network at all: nothing beyond the empty "none" entry.
    expect(Object.keys(found.NetworkSettings.Networks).filter((n) => n !== 'none')).toEqual([]);
  });
});
