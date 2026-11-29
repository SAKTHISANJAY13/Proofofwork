import { DIFFICULTY_LABELS } from '../../components/difficulty.js';
import { SEARCH_MAX, SLUG_PATTERN, TOPICS_MAX } from './constants.js';

/** The filters in the address, ignoring anything that isn't a valid filter. */
export function readFilters(params) {
  const difficulty = params.get('difficulty') ?? '';
  return {
    q: (params.get('q') ?? '').slice(0, SEARCH_MAX),
    difficulty: difficulty in DIFFICULTY_LABELS ? difficulty : '',
    skills: [...new Set(params.getAll('skill'))]
      .filter((slug) => SLUG_PATTERN.test(slug))
      .slice(0, TOPICS_MAX),
  };
}

/** Filters (and optionally a status) as address parameters. */
export function toSearchParams({ q, difficulty, skills, status }) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  if (difficulty) params.set('difficulty', difficulty);
  for (const skill of skills) params.append('skill', skill);
  return params;
}

export const isFiltered = ({ q, difficulty, skills, status }) =>
  Boolean(q || difficulty || status || skills.length);
