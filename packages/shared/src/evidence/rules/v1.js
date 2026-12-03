/**
 * Evidence rules v1 (docs/evidence-rules.md §4). Released rules are never edited: a
 * change is a new file and a new version, applied by an audited recalculation.
 */
export const RULES_V1 = Object.freeze({
  version: 'v1',
  demonstrated: Object.freeze({
    minUniquePassed: 3,
    minPassedMediumOrHard: 1,
    /** Challenges that can be graded for the skill right now. */
    minAvailable: 4,
  }),
  /** A label applied when reading; the status does not decay (E5). */
  staleAfterDays: 365,
});
