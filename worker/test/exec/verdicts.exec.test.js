/** Compiling and judging single runs with the real GNU g++ in the sandbox. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { containersLeft, realSandbox } from './sandbox.js';

let executor;
beforeAll(async () => {
  ({ executor } = await realSandbox());
});
afterAll(async () => expect(await containersLeft()).toBe(0));

const compile = (source) => executor.compile(Buffer.from(source));
const limits = { timeLimitMs: 1000, memoryLimitMb: 256 };

async function execute(source, input = '', over = {}) {
  const built = await compile(source);
  expect(built.diagnostics).toBeUndefined();
  const result = await executor.run({
    binary: built.binary,
    input: Buffer.from(input),
    limits: { ...limits, ...over },
  });
  return { ...result, out: result.stdout?.toString() };
}

describe('the compiler', () => {
  it('is GNU g++ 14.2.0 with C++17, and the whole path works', async () => {
    await expect(executor.check()).resolves.toMatchObject({ runtime: 'runsc' });
    const result = await execute(
      '#include <cstdio>\nint main() {\n#ifdef __clang__\n  return 1;\n#endif\n' +
        '  std::printf("%d.%d %ld", __GNUC__, __GNUC_MINOR__, __cplusplus); }\n',
    );
    expect(result.out).toBe('14.2 201703');
  });

  it('compiles a typical solution that uses the whole standard library', async () => {
    const result = await execute(
      '#include <bits/stdc++.h>\nusing namespace std;\n' +
        'int main() { ios::sync_with_stdio(false); int n; cin >> n; vector<long long> v(n);\n' +
        '  for (auto& x : v) cin >> x; sort(v.begin(), v.end());\n' +
        '  cout << accumulate(v.begin(), v.end(), 0LL) << "\\n"; }\n',
      '3\n5 1 4\n',
    );
    expect(result).toMatchObject({ verdict: null, out: '10\n' });
  });

  it('passes input through byte for byte', async () => {
    const result = await execute(
      '#include <cstdio>\nint main() { int c; while ((c = std::getchar()) != EOF) std::putchar(c); }\n',
      'a\r\n  b\t\n\né ü\n',
    );
    expect(result.out).toBe('a\r\n  b\t\n\né ü\n');
  });

  it('explains an error in the file', async () => {
    const result = await compile('int main() {\n  return missing;\n}\n');
    expect(result.compiled).toBe(false);
    expect(result.diagnostics).toContain("main.cpp:2:10: error: 'missing' was not declared");
    expect(result.diagnostics).toContain('2 |   return missing;');
    expect(result.diagnostics).not.toContain('/work');
  });

  it('explains a linker error', async () => {
    const result = await compile('int missing();\nint main() { return missing(); }\n');
    expect(result.diagnostics).toContain('undefined reference to `missing()');
    expect(result.diagnostics).not.toMatch(/\/work|\/usr/);
  });

  it.each([
    ['including a system file', '#include "/etc/passwd"\nint main() {}\n', /root:|daemon|\/etc/],
    [
      'including the system’s description',
      '#include "/etc/os-release"\nint main() {}\n',
      /Debian|PRETTY_NAME|\/etc/,
    ],
    [
      'renaming itself after a system file',
      '#line 1 "/etc/passwd"\nint x = missing;\n',
      /root:|daemon|\/etc/,
    ],
    [
      'an assembler directive reading a file',
      'asm(".incbin \\"/etc/passwd\\"");\nint x = ;\n',
      /root:/,
    ],
  ])('shows nothing of other files when %s', async (_name, source, leaked) => {
    const result = await compile(source);
    expect(result.compiled).toBe(false);
    expect(result.diagnostics).not.toMatch(leaked);
  });

  it.each([
    ['an endless file', '#include </dev/zero>\nint main() {}\n'],
    ['endless random data', '#include </dev/urandom>\nint main() {}\n'],
    [
      'exponential macros',
      '#define A(x) x x x x x x x x x x\n#define B(x) A(A(A(A(x))))\nint main() { B(B(;)) }\n',
    ],
    [
      'exponential templates',
      'template <int N, int M> struct B { static constexpr long v = B<N-1, 2*M>::v + B<N-1, 2*M+1>::v; };\n' +
        'template <int M> struct B<0, M> { static constexpr long v = M; };\nint main() { return (int)B<40, 1>::v; }\n',
    ],
    [
      'an endless constant',
      'constexpr long f() { long s = 0; for (long i = 0; i < (1L << 40); ++i) s += i; return s; }\nint main() { constexpr long x = f(); return (int)x; }\n',
    ],
    ['a program too large to keep', 'char a[200u << 20] = {1};\nint main() { return a[1]; }\n'],
    ['including itself', '#include __FILE__\n'],
    ['empty source', '\n'],
  ])('ends %s as a compilation error', async (_name, source) => {
    const result = await compile(source);
    expect(result.compiled).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(result.diagnostics)).toBeLessThanOrEqual(16 * 1024);
  });

  // The only files found whose reading never ends (it takes the whole wall limit).
  it.each(['/dev/ptmx', '/dev/pts/ptmx'])(
    'blames the code, not the platform, for including %s',
    async (path) => {
      const result = await compile(`#include "${path}"\nint main() {}\n`);
      expect(result).toEqual({
        compiled: false,
        diagnostics: expect.stringContaining('includes a device'),
      });
    },
  );

  it('can’t be given options by the source', async () => {
    const result = await compile('#pragma GCC optimize("O0")\n// -fplugin=/tmp/x\nint main() {}\n');
    expect(result.compiled).toBe(true);
  });
});

describe('running', () => {
  it.each([
    [
      'reads through a null pointer',
      'int main() { volatile int* volatile p = nullptr; return *p; }',
      11,
    ],
    ['aborts', '#include <cstdlib>\nint main() { std::abort(); }', 6],
    ['throws', '#include <stdexcept>\nint main() { throw std::runtime_error("SECRET"); }', 6],
    [
      'recurses without end',
      'int f(int n) { volatile char b[4096]; b[0] = 1; return f(n + 1) + b[0]; }\nint main() { return f(0); }',
      11,
    ],
  ])('reports a program that %s', async (_name, source, signal) => {
    const result = await execute(source);
    expect(result).toMatchObject({
      verdict: 'RUNTIME_ERROR',
      runtimeError: { signal, exitCode: null },
    });
    expect(JSON.stringify({ ...result, stdout: undefined, out: undefined })).not.toContain(
      'SECRET',
    );
  });

  it('reports a non-zero exit', async () => {
    expect(await execute('int main() { return 3; }')).toMatchObject({
      verdict: 'RUNTIME_ERROR',
      runtimeError: { exitCode: 3, signal: null },
    });
  });

  it('doesn’t count memory a program reserves and never touches', async () => {
    // gVisor grants the reservation; only memory in use is measured.
    const result = await execute(
      '#include <cstdio>\n#include <cstdlib>\n' +
        'int main() { char* volatile p = static_cast<char*>(std::malloc(4UL << 30));\n' +
        '  std::puts(p ? "reserved" : "refused"); }\n',
    );
    expect(result).toMatchObject({ verdict: null, out: 'reserved\n' });
    expect(result.memoryKb).toBeLessThan(16 * 1024);
  });

  it('gives the same answer every time', async () => {
    const built = await compile(
      '#include <cstdio>\nint main() { int n; if (std::scanf("%d", &n) != 1) return 1; std::printf("%d\\n", n * n); }\n',
    );
    for (let i = 1; i <= 10; i += 1) {
      const result = await executor.run({
        binary: built.binary,
        input: Buffer.from(`${i}`),
        limits,
      });
      expect([result.verdict, String(result.stdout)]).toEqual([null, `${i * i}\n`]);
    }
  });
});
