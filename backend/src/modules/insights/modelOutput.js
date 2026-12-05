/**
 * A model's answer is untrusted input. It is accepted whole or not at all: the right
 * shape, only skills and challenges that were sent, bounded plain text. This can't
 * prove a sentence is true; the server's facts beside it are what counts.
 */
import { z } from 'zod';
import { INSIGHT_LIMITS } from '@proofwork/shared/constants';

const FORBIDDEN = [
  /https?:|www\./i, // links
  /[<>`]|\]\(|\*\*|^\s*#/m, // markup
  /%|\bper ?cent/i, // invented scores
];

const prose = (max) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !FORBIDDEN.some((pattern) => pattern.test(value)));

const schema = z
  .object({
    summary: prose(600),
    skillNotes: z.array(z.object({ skill: z.string(), note: prose(300) }).strict()).max(8),
    recommendations: z
      .array(z.object({ ref: z.string(), reason: prose(300) }).strict())
      .max(INSIGHT_LIMITS.RECOMMENDATIONS_MAX),
  })
  .strict();

const unique = (values) => new Set(values).size === values.length;

/**
 * @returns {object | null} the analysis, or null if any part of it is unacceptable
 */
export function checkModelOutput(output, { refs, skillSlugs }) {
  const parsed = schema.safeParse(output);
  if (!parsed.success) return null;
  const { skillNotes, recommendations } = parsed.data;
  const known =
    skillNotes.every((n) => skillSlugs.has(n.skill)) &&
    recommendations.every((r) => refs.has(r.ref));
  const distinct =
    unique(skillNotes.map((n) => n.skill)) && unique(recommendations.map((r) => r.ref));
  // Something to recommend and nothing recommended is not an answer.
  const answered = refs.size === 0 || recommendations.length > 0;
  return known && distinct && answered ? parsed.data : null;
}
