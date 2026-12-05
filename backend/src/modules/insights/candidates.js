/**
 * The deterministic half of skill guidance. Pure: from stored facts to what each
 * skill's results say, which challenges to suggest and why. A model never decides any
 * of this; at most it picks among these candidates and words an explanation.
 */
import {
  DIFFICULTY,
  EVIDENCE_STATUS,
  INSIGHT_LIMITS,
  SKILL_GROUP,
  SKILL_KIND,
  SKILL_STATUS,
} from '@proofwork/shared/constants';
import { REQUIREMENT, requirementsFor } from '@proofwork/shared/evidence';

const { EASY, MEDIUM, HARD } = DIFFICULTY;

function groupOf(skill, status) {
  if (status === EVIDENCE_STATUS.DEMONSTRATED) return SKILL_GROUP.DEMONSTRATED;
  if (status === EVIDENCE_STATUS.PARTIALLY_DEMONSTRATED) return SKILL_GROUP.PARTIAL;
  if (status === EVIDENCE_STATUS.ASSESSED) return SKILL_GROUP.FAILED;
  return skill.kind === SKILL_KIND.CLAIM_ONLY
    ? SKILL_GROUP.NOT_ASSESSABLE
    : SKILL_GROUP.NOT_ASSESSED;
}

/**
 * One entry for every skill the student has claimed or been assessed on, plus every
 * active skill that could be assessed.
 *
 * @param {object} input
 * @param {object[]} input.skills the taxonomy
 * @param {Set<string>} input.claimed skill ids
 * @param {(skillId: string, claimed: boolean) => object} input.standing
 */
export function skillFacts({ skills, claimed, standing }) {
  return skills.flatMap((skill) => {
    const id = String(skill._id);
    const isClaimed = claimed.has(id);
    const { row, rules, available, status } = standing(id, isClaimed);
    const active = skill.status !== SKILL_STATUS.INACTIVE;
    const assessable = skill.kind !== SKILL_KIND.CLAIM_ONLY;
    if (!isClaimed && !row && !(active && assessable)) return [];
    return [
      {
        id,
        slug: skill.slug,
        name: skill.name,
        kind: skill.kind,
        active,
        claimed: isClaimed,
        status,
        group: groupOf(skill, status),
        assessed: row?.uniqueAssessed ?? 0,
        passed: row?.uniquePassed ?? 0,
        available,
        unmet: requirementsFor({ facts: row, available, rules }).filter((r) => !r.met),
        needed: rules.demonstrated,
      },
    ];
  });
}

const PRIORITY = [
  (f) => f.group === SKILL_GROUP.PARTIAL,
  (f) => f.group === SKILL_GROUP.FAILED,
  (f) => f.group === SKILL_GROUP.NOT_ASSESSED && f.claimed,
  (f) => f.group === SKILL_GROUP.NOT_ASSESSED,
  (f) => f.group === SKILL_GROUP.DEMONSTRATED,
];
const priorityOf = (fact) => PRIORITY.findIndex((matches) => matches(fact));

const unmet = (fact, key) => fact.unmet.some((r) => r.key === key);

function difficultyOrder(fact) {
  if (fact.passed === 0) return [EASY, MEDIUM, HARD];
  if (unmet(fact, REQUIREMENT.PASSED_MEDIUM_OR_HARD)) return [MEDIUM, HARD, EASY];
  return [MEDIUM, EASY, HARD];
}

/**
 * The skill a challenge would be suggested for. Every challenge carries the umbrella
 * and a language, so topics decide; those two only when there is no topic.
 */
function focusSkill(challenge, factsById) {
  const tagged = challenge.skillIds
    .map((id) => factsById.get(id))
    .filter((fact) => fact?.active && priorityOf(fact) >= 0);
  const topics = tagged.filter((fact) => fact.kind === SKILL_KIND.TOPIC);
  return (topics.length ? topics : tagged).sort(
    (a, b) => priorityOf(a) - priorityOf(b) || a.slug.localeCompare(b.slug),
  )[0];
}

/**
 * Challenges worth suggesting, best first. Passed ones are left out. Skills take
 * turns, so the list isn't five challenges for one skill.
 *
 * @param {object} input
 * @param {object[]} input.facts from skillFacts
 * @param {object[]} input.challenges from challenges.openChallenges
 * @param {Map<string, { passed: boolean }>} input.history by challenge id
 */
export function rankCandidates({ facts, challenges, history }) {
  const factsById = new Map(facts.map((f) => [f.id, f]));
  const bySkill = new Map();
  for (const challenge of challenges) {
    const past = history.get(challenge.challengeId);
    if (past?.passed) continue;
    const focus = focusSkill(challenge, factsById);
    if (!focus) continue;
    const entry = { ...challenge, focus, previouslyAttempted: Boolean(past) };
    bySkill.set(focus.id, [...(bySkill.get(focus.id) ?? []), entry]);
  }

  const ordered = [...bySkill.values()].flatMap((entries) => {
    const order = difficultyOrder(entries[0].focus);
    return entries
      .sort(
        (a, b) =>
          order.indexOf(a.difficulty) - order.indexOf(b.difficulty) ||
          Number(a.previouslyAttempted) - Number(b.previouslyAttempted) ||
          b.publishedAt - a.publishedAt ||
          a.slug.localeCompare(b.slug),
      )
      .map((entry, turn) => ({ entry, turn }));
  });

  return ordered
    .sort(
      (a, b) =>
        a.turn - b.turn ||
        priorityOf(a.entry.focus) - priorityOf(b.entry.focus) ||
        a.entry.focus.slug.localeCompare(b.entry.focus.slug),
    )
    .slice(0, INSIGHT_LIMITS.CANDIDATES_MAX)
    .map(({ entry }) => entry);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The fact behind a suggestion. Written here, never by a model. */
export function evidenceLine(fact) {
  if (fact.group === SKILL_GROUP.NOT_ASSESSED) {
    return `${fact.name}: not assessed yet. That says nothing about what you know.`;
  }
  return `${fact.name}: ${fact.passed} of ${plural(fact.assessed, 'assessed challenge')} passed.`;
}

/** Why a candidate is suggested, without a model. */
export function ruleReason({ focus, previouslyAttempted }) {
  const parts = [];
  if (focus.group === SKILL_GROUP.PARTIAL) {
    if (unmet(focus, REQUIREMENT.AVAILABLE_CHALLENGES)) {
      parts.push(
        `More practice for ${focus.name}. Demonstrated needs at least ${focus.needed.minAvailable} available challenges, and there are ${focus.available}.`,
      );
    } else if (unmet(focus, REQUIREMENT.PASSED_MEDIUM_OR_HARD)) {
      parts.push(`Demonstrated needs a Medium or Hard pass in ${focus.name}.`);
    } else {
      parts.push(
        `Demonstrated needs ${focus.needed.minUniquePassed} passed ${focus.name} challenges.`,
      );
    }
  } else if (focus.group === SKILL_GROUP.FAILED) {
    parts.push(`A next step towards a first pass in ${focus.name}.`);
  } else if (focus.group === SKILL_GROUP.NOT_ASSESSED) {
    parts.push(
      focus.claimed
        ? `You claim ${focus.name}; this would be a way to assess it.`
        : `This would assess ${focus.name}.`,
    );
  } else {
    parts.push(`Further practice in ${focus.name}.`);
  }
  if (previouslyAttempted) parts.push('You tried this one before without passing it.');
  return parts.join(' ');
}
