/** Judging with a scripted executor: order, precedence and the run-time budget. */
import { describe, expect, it } from 'vitest';
import { EVALUATION_LIMITS } from '@proofwork/shared/constants';
import { judgeTests, largest } from './judge.js';
import { preview } from './preview.js';

const test = (visibility, name) => ({
  testCaseId: name,
  visibility,
  input: Buffer.from(name),
  expected: Buffer.from(`out-${name}\n`),
});
// Version order mixes visibilities.
const tests = [
  test('HIDDEN', 'h1'),
  test('PUBLIC', 'p1'),
  test('HIDDEN', 'h2'),
  test('PUBLIC', 'p2'),
];

const finished = (name, over = {}) => ({
  verdict: null,
  cpuTimeMs: 10,
  wallTimeMs: 20,
  memoryKb: 1000,
  stdout: Buffer.from(`out-${name}`),
  ...over,
});

function scripted(answers = {}) {
  const ran = [];
  return {
    ran,
    run: async ({ input }) => {
      const name = String(input);
      ran.push(name);
      return answers[name] ?? finished(name);
    },
  };
}

const judge = (executor, over = {}) =>
  judgeTests({ executor, binary: Buffer.from('b'), tests, limits: {}, ...over });

describe('judging a program', () => {
  it('runs public tests first and reports in the version’s order', async () => {
    const executor = scripted();
    const { results, firstFailure } = await judge(executor);
    expect(executor.ran).toEqual(['p1', 'p2', 'h1', 'h2']);
    expect(results.map((r) => [r.testCaseId, r.verdict])).toEqual(
      tests.map((t) => [t.testCaseId, 'ACCEPTED']),
    );
    expect(firstFailure).toBeNull();
  });

  it('runs every test after a failure, and names the first in the order run', async () => {
    const executor = scripted({
      h1: finished('h1', { verdict: 'TIME_LIMIT_EXCEEDED', stdout: undefined }),
      p2: finished('wrong'),
    });
    const { results, firstFailure } = await judge(executor);
    expect(executor.ran).toHaveLength(4);
    expect(results.map((r) => r.verdict)).toEqual([
      'TIME_LIMIT_EXCEEDED',
      'ACCEPTED',
      'ACCEPTED',
      'WRONG_ANSWER',
    ]);
    expect(firstFailure).toMatchObject({ testCaseId: 'p2', verdict: 'WRONG_ANSWER' });
  });

  it('doesn’t compare the output of a run that already has a verdict', async () => {
    const executor = scripted({ p1: finished('p1', { verdict: 'RUNTIME_ERROR' }) });
    expect((await judge(executor)).results[1].verdict).toBe('RUNTIME_ERROR');
  });

  it('stops running once the total run time is used, failing the rest as too slow', async () => {
    const executor = scripted({
      p1: finished('p1', { wallTimeMs: 600 }),
      p2: finished('p2', { wallTimeMs: 400 }),
    });
    const { results, firstFailure } = await judge(executor, { totalRunMs: 1000 });
    expect(executor.ran).toEqual(['p1', 'p2']);
    expect(results[0]).toMatchObject({
      verdict: 'TIME_LIMIT_EXCEEDED',
      cpuTimeMs: null,
      wallTimeMs: null,
      memoryKb: null,
    });
    expect(firstFailure.testCaseId).toBe('h1');
  });

  it('stops between tests when told to', async () => {
    const controller = new AbortController();
    const executor = scripted();
    const run = executor.run;
    executor.run = async (job) => {
      controller.abort(new Error('SHUTDOWN'));
      return run(job);
    };
    await expect(judge(executor, { signal: controller.signal })).rejects.toThrow('SHUTDOWN');
    expect(executor.ran).toHaveLength(1);
  });

  it('passes a platform failure on instead of judging', async () => {
    const executor = {
      run: async () => {
        throw new Error('sandbox away');
      },
    };
    await expect(judge(executor)).rejects.toThrow('sandbox away');
  });

  it('takes the largest of what was measured', () => {
    expect(largest([{ a: 1 }, { a: null }, { a: 3 }], 'a')).toBe(3);
    expect(largest([{ a: null }], 'a')).toBeNull();
  });
});

describe('the output preview', () => {
  const max = EVALUATION_LIMITS.OUTPUT_PREVIEW_BYTES_MAX;
  const of = (data) => preview(Buffer.from(data), max);

  it('keeps short output whole', () => {
    expect(of('42\n')).toEqual({ text: '42\n', truncated: false });
    expect(of('x'.repeat(max))).toMatchObject({ truncated: false });
    expect(of('﻿')).toEqual({ text: '﻿', truncated: false });
  });

  it('cuts long output at a whole character, within the limit', () => {
    for (const unit of ['x', 'é', '世', '😀']) {
      for (const lead of ['', 'a', 'ab', 'abc']) {
        const whole = lead + unit.repeat(max + 1);
        const { text, truncated } = of(whole);
        expect(truncated).toBe(true);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(max);
        expect(Buffer.byteLength(text)).toBeGreaterThan(max - 4);
        expect(whole.startsWith(text)).toBe(true);
      }
    }
  });

  it('stays within the limit for bytes that aren’t text', () => {
    const { text, truncated } = preview(Buffer.alloc(max, 0xff), max);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(max);
    expect(text.isWellFormed()).toBe(true);
    expect(truncated).toBe(true);
  });
});
