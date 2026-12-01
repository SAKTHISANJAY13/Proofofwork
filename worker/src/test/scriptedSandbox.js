/**
 * A sandbox that runs nothing: it answers as the real one would for a program that
 * adds the numbers of its input. For tests of the worker around the sandbox; what
 * the sandbox itself does is proven in worker/test/exec.
 */
import { SandboxError } from '../sandbox/index.js';
import { report } from './fakeDocker.js';

const answer = (stdout = '', over = {}) => ({
  report: report(over),
  stdout: Buffer.from(stdout),
  messages: Buffer.alloc(0),
  exitCode: 0,
  oomKilled: false,
});

const sum = (input) =>
  String(input)
    .trim()
    .split(/\s+/)
    .reduce((total, n) => total + Number(n), 0);

export function scriptedSandbox() {
  const state = {
    /** False: every call fails as if the VM were gone. */
    up: true,
    /** Runs of these inputs fail as the platform's fault would. */
    failing: new Set(),
    /** While set, runs of a submission wait for it. */
    hold: null,
    runs: [],
  };
  const reachable = () => {
    if (!state.up) throw new SandboxError('SANDBOX_UNAVAILABLE', 'Docker didn’t answer: test');
  };
  return {
    state,
    imageId: `sha256:${'c'.repeat(64)}`,
    runtime: 'runsc',
    async verify() {
      reachable();
    },
    async removeExpired() {
      reachable();
      return 0;
    },
    async run(request, { signal } = {}) {
      reachable();
      if (request.mode === 'compile') return answer('BIN', { binaryBytes: 3 });
      if (String(request.second) === '19 23\n') return answer('42 201703 14.2.0\n');
      state.runs.push(String(request.second));
      if (state.hold) {
        await Promise.race([
          state.hold,
          new Promise((_, reject) =>
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
          ),
        ]);
        reachable();
      }
      if (state.failing.has(String(request.second))) {
        return { ...answer(), report: null, exitCode: 2 };
      }
      return answer(`${sum(request.second)}\n`);
    },
  };
}
