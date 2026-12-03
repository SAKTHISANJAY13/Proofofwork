import { z } from 'zod';
import { EVIDENCE_STATUS } from '@proofwork/shared/constants';
import { objectIdString } from '../../lib/schemas.js';
import { slug } from '../challenges/challenges.validators.js';

/** `skill` once or repeated: 1 to 5 of them (browsing everyone is not offered). */
const skills = z.preprocess(
  (value) => (value === undefined || Array.isArray(value) ? value : [value]),
  z
    .array(slug, 'Choose at least one skill.')
    .min(1, 'Choose at least one skill.')
    .max(5, 'Choose at most 5 skills.')
    .transform((list) => [...new Set(list)]),
);

export const searchQuery = z.strictObject({
  skill: skills,
  status: z
    .enum([
      EVIDENCE_STATUS.ASSESSED,
      EVIDENCE_STATUS.PARTIALLY_DEMONSTRATED,
      EVIDENCE_STATUS.DEMONSTRATED,
    ])
    .default(EVIDENCE_STATUS.DEMONSTRATED),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const studentId = objectIdString('Invalid candidate id.');
export const candidateParams = z.strictObject({ studentId });
export const candidateSkillParams = z.strictObject({ studentId, slug });
export const pageQuery = z.strictObject({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const noQuery = z.strictObject({});
