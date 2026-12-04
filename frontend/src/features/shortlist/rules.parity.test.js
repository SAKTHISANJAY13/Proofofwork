// @vitest-environment node
/** The shortlist limits the frontend repeats must stay the server's. */
import { describe, expect, it } from 'vitest';
import { SHORTLIST_LIMITS } from '../../../../packages/shared/src/constants/index.js';
import { COMPARE_MAX, COMPARE_MIN, NOTE_MAX } from './limits.js';

describe('shortlist rules parity', () => {
  it('uses the server’s limits', () => {
    expect({ NOTE_MAX, COMPARE_MIN, COMPARE_MAX }).toEqual({
      NOTE_MAX: SHORTLIST_LIMITS.NOTE_MAX,
      COMPARE_MIN: SHORTLIST_LIMITS.COMPARE_MIN,
      COMPARE_MAX: SHORTLIST_LIMITS.COMPARE_MAX,
    });
  });
});
