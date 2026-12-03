import { RULES_V1 } from './v1.js';

const RULES = Object.freeze({ [RULES_V1.version]: RULES_V1 });

export const ACTIVE_RULES_VERSION = RULES_V1.version;

/** Old versions stay here, so stored rows can always be read under their own rules. */
export function rulesFor(version) {
  const rules = Object.hasOwn(RULES, version) ? RULES[version] : null;
  if (!rules) throw new Error(`Unknown evidence rules version: ${version}`);
  return rules;
}
