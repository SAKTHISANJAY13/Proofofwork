import { COMPARE_MAX } from './limits.js';

/**
 * The candidates picked for comparison live in the address (`?c=id&c=id`), so going
 * to a candidate and back keeps them.
 */
export const readSelection = (params) =>
  [...new Set(params.getAll('c'))].filter((id) => /^[a-f0-9]{24}$/.test(id)).slice(0, COMPARE_MAX);

export function toSelection(ids) {
  const params = new URLSearchParams();
  for (const id of ids) params.append('c', id);
  return params;
}
