// @vitest-environment node
/**
 * The frontend repeats a few server rules for quick feedback. These tests import the
 * server's own code and fail if the two copies drift apart.
 */
import { describe, expect, it } from 'vitest';
import {
  SUBMISSION_LIMITS,
  SUBMISSION_STATE,
} from '../../../../packages/shared/src/constants/index.js';
import * as server from '../../../../packages/shared/src/submissions/source.js';
import { SUBMISSION_STATE_LABELS } from '../../components/submissionState.js';
import {
  ACTIVE_STATES,
  PER_DAY,
  PER_MINUTE,
  SOURCE_BYTES_MAX,
  sourceByteLength,
  sourceProblem,
} from './constants.js';

const samples = [
  undefined,
  42,
  '',
  ' \r\n\t',
  'int main() {}',
  '\tx\r\n',
  'café 漢字 🎉',
  'x'.repeat(65_536),
  'x'.repeat(65_537),
  'é'.repeat(32_768),
  'é'.repeat(32_769),
  'a\0b',
  'a\u000bb',
  'a\u001fb',
  'a\u007fb',
  'a\u0085b',
  'a b',
  'a\ud800b',
  'a\udc00',
];

describe('client submission rules match the server', () => {
  it('accepts and refuses the same source code', () => {
    for (const [index, sample] of samples.entries()) {
      expect(sourceProblem(sample), `sample ${index}`).toBe(server.sourceProblem(sample));
      if (typeof sample === 'string' && sample.isWellFormed()) {
        expect(sourceByteLength(sample)).toBe(server.sourceByteLength(sample));
      }
    }
  });

  it('limits and states', () => {
    expect(SOURCE_BYTES_MAX).toBe(SUBMISSION_LIMITS.SOURCE_BYTES_MAX);
    expect([PER_MINUTE, PER_DAY]).toEqual([
      SUBMISSION_LIMITS.PER_MINUTE,
      SUBMISSION_LIMITS.PER_DAY,
    ]);
    expect(Object.keys(SUBMISSION_STATE_LABELS)).toEqual(Object.values(SUBMISSION_STATE));
    expect(ACTIVE_STATES).toEqual(['QUEUED', 'PROCESSING']);
  });
});
