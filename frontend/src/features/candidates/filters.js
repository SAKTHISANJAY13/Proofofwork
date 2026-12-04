import { SLUG_PATTERN } from '../challenges/constants.js';

/** The search lives in the address, so it can be shared with a colleague and reloaded. */
export const MAX_SKILLS = 5;
/** The minimums the server accepts. A claim alone can't be searched for. */
export const STATUS_OPTIONS = [
  {
    value: 'DEMONSTRATED',
    label: 'Demonstrated',
    hint: 'Met every requirement for each chosen skill.',
  },
  {
    value: 'PARTIALLY_DEMONSTRATED',
    label: 'Partially demonstrated or better',
    hint: 'Passed at least one challenge for each chosen skill.',
  },
  {
    value: 'ASSESSED',
    label: 'Assessed or better',
    hint: 'Attempted graded challenges for each chosen skill; may have passed none.',
  },
];

export function readSearch(params) {
  const skills = [...new Set(params.getAll('skill'))]
    .filter((s) => SLUG_PATTERN.test(s))
    .slice(0, MAX_SKILLS);
  const status = params.get('status');
  return {
    skills,
    status: STATUS_OPTIONS.some((o) => o.value === status) ? status : 'DEMONSTRATED',
  };
}

export function toSearch({ skills, status }) {
  const params = new URLSearchParams();
  for (const skill of skills) params.append('skill', skill);
  if (status !== 'DEMONSTRATED') params.set('status', status);
  return params;
}
