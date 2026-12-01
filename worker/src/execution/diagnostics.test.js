/**
 * The sample outputs here are what g++ 14.2 in the sandbox image printed;
 * worker/test/exec checks the same cases against the real compiler.
 */
import { describe, expect, it } from 'vitest';
import { EVALUATION_LIMITS } from '@proofwork/shared/constants';
import { compileDiagnostics } from './diagnostics.js';

const show = (text, reason = 'ERRORS') => compileDiagnostics(Buffer.from(text), reason);

describe('compiler messages', () => {
  it('keeps messages about the submitted file, with the quoted lines and fixes', () => {
    const text = [
      "main.cpp: In function 'int main()':",
      "main.cpp:3:3: error: 'cout' was not declared in this scope; did you mean 'std::cout'?",
      '    3 |   cout << 1;',
      '      |   ^~~~',
      '      |   std::cout',
      'main.cpp:1:1: note: include <algorithm>',
      '  +++ |+#include <algorithm>',
      '......',
      'compilation terminated due to -fmax-errors=20.',
      '',
    ].join('\n');
    expect(show(text)).toBe(text.trimEnd());
  });

  it('drops what is quoted from any other file', () => {
    const shown = show(
      [
        'In file included from main.cpp:1:',
        "/etc/passwd:1:5: error: found ':' in nested-name-specifier, expected '::'",
        '    1 | root:x:0:0:root:/root:/bin/bash',
        '      |     ^',
        '      |     ::',
        "/etc/passwd:2:1: error: 'daemon' does not name a type",
        '    2 | daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin',
        "main.cpp:2:1: error: expected initializer before 'int'",
        '    2 | int main() {}',
      ].join('\n'),
    );
    expect(shown).toBe(
      "main.cpp:2:1: error: expected initializer before 'int'\n    2 | int main() {}",
    );
  });

  it('drops include chains and system headers, keeping what is said about the file', () => {
    const shown = show(
      [
        'In file included from /usr/include/c++/14/algorithm:61,',
        '                 from main.cpp:1:',
        "/usr/include/c++/14/bits/stl_algo.h:1914:20: error: no match for 'operator-'",
        ' 1914 |  std::__lg(__last - __first) * 2,',
        'main.cpp:5:7:   required from here',
        '    5 |   std::sort(a.begin(), a.end());',
        '/usr/include/c++/14/bits/stl_iterator.h:620:5: note: candidate',
        '  620 |     operator-(const reverse_iterator& __x,',
      ].join('\n'),
    );
    expect(shown).toBe(
      'main.cpp:5:7:   required from here\n    5 |   std::sort(a.begin(), a.end());',
    );
  });

  it('takes container paths out of messages', () => {
    expect(
      show("main.cpp:1:1: error: no member in '/usr/include/c++/14/vector' or /proc/self/maps"),
    ).toBe("main.cpp:1:1: error: no member in '<system file>' or <system file>");
  });

  it('keeps linker errors about the file', () => {
    expect(
      show(
        [
          "/usr/bin/ld: /work/ccAbC123.o: in function `main':",
          "main.cpp:(.text.startup+0x10): undefined reference to `missing()'",
          'collect2: error: ld returned 1 exit status',
        ].join('\n'),
      ),
    ).toBe(
      "main.cpp:(.text.startup+0x10): undefined reference to `missing()'\n" +
        'collect2: error: ld returned 1 exit status',
    );
  });

  it('says so when there is nothing about the file to show', () => {
    for (const text of [
      '',
      "/work/ccAWSWOM.s:5: Error: unable to include `/dev/zero'",
      '/proc/self/mountinfo:1:1: error: expected unqualified-id\n    1 | 16 15 0:19 / /',
    ]) {
      expect(show(text)).toBe('The compiler reported an error outside your file.');
    }
  });

  it.each([
    ['MEMORY', 'The compiler ran out of memory.'],
    ['TIME', 'Compiling took too long.'],
    ['TOO_LARGE', 'The compiled program is too large.'],
  ])('names the reason %s in its own words', (reason, text) => {
    expect(show('g++-14: internal compiler error: Killed (program cc1plus)', reason)).toBe(text);
  });

  it('removes terminal escapes and other control characters', () => {
    expect(show('main.cpp:1:1: error: \u001b[31mred\u0007\u0000\r')).toBe(
      'main.cpp:1:1: error: [31mred',
    );
  });

  it('cuts at a line, within the limit, and says it did', () => {
    const line = `main.cpp:1:1: error: ${'é'.repeat(100)}`;
    const shown = show(Array(500).fill(line).join('\n'));
    expect(Buffer.byteLength(shown)).toBeLessThanOrEqual(
      EVALUATION_LIMITS.COMPILE_OUTPUT_BYTES_MAX,
    );
    const lines = shown.split('\n');
    expect(lines.at(-1)).toBe('… (more messages left out)');
    expect(new Set(lines.slice(0, -1))).toEqual(new Set([line]));
  });

  it('never returns nothing, even for one enormous line or invalid bytes', () => {
    expect(show(`main.cpp:1:1: error: ${'x'.repeat(100_000)}`)).toBe('… (more messages left out)');
    const invalid = Buffer.concat([
      Buffer.from('main.cpp:1:1: error: '),
      Buffer.from([0xff, 0xfe]),
    ]);
    expect(compileDiagnostics(invalid, 'ERRORS')).toContain('main.cpp:1:1: error:');
  });
});
