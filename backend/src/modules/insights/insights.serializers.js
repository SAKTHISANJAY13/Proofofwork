/**
 * The student's own guidance, from an allow-list. No internal ids, submissions, code,
 * test results, prompts or anything about another person.
 */
import { evidenceLine, ruleReason } from './candidates.js';

const toSkill = (fact) => ({
  slug: fact.slug,
  name: fact.name,
  group: fact.group,
  status: fact.status,
  claimed: fact.claimed,
  active: fact.active,
  assessed: fact.assessed,
  passed: fact.passed,
  available: fact.available,
  demonstratedReachable: fact.available >= fact.needed.minAvailable,
});

/** Title, difficulty, skills and evidence always come from the database. */
const toChallenge = (challenge, skills) => ({
  slug: challenge.slug,
  title: challenge.title,
  version: challenge.versionNumber,
  difficulty: challenge.difficulty,
  skills: challenge.skillIds
    .map((id) => skills.get(id))
    .filter(Boolean)
    .map((skill) => ({ slug: skill.slug, name: skill.name })),
});

const toRecommendation = (candidate, skills) => ({
  ...toChallenge(candidate, skills),
  previouslyAttempted: candidate.previouslyAttempted,
  reason: ruleReason(candidate),
  evidence: evidenceLine(candidate.focus),
});

/**
 * A stored analysis, checked against today: a challenge that is no longer open, has
 * a new version or has since been passed is dropped.
 */
function toAnalysis(record, { challenges, candidates, facts, skills }) {
  const open = new Map(challenges.map((c) => [c.challengeId, c]));
  const stillSuggested = new Map(candidates.map((c) => [c.challengeId, c]));
  const names = new Map(facts.map((f) => [f.slug, f.name]));
  return {
    summary: record.analysis.summary,
    skillNotes: record.analysis.skillNotes
      .filter((n) => names.has(n.slug))
      .map((n) => ({ slug: n.slug, name: names.get(n.slug), note: n.note })),
    recommendations: record.analysis.recommendations.flatMap((r) => {
      const id = String(r.challengeId);
      const challenge = open.get(id);
      const candidate = stillSuggested.get(id);
      if (!candidate || challenge?.versionNumber !== r.versionNumber) return [];
      return [
        {
          ...toChallenge(challenge, skills),
          previouslyAttempted: candidate.previouslyAttempted,
          reason: r.reason,
          evidence: evidenceLine(candidate.focus),
        },
      ];
    }),
  };
}

function toAi({ record, ...ai } = { state: 'UNAVAILABLE' }, gathered) {
  if (!record) return ai;
  return { ...ai, generatedAt: record.generatedAt, analysis: toAnalysis(record, gathered) };
}

export const toInsights = ({ ai, recommended, ...gathered }) => ({
  calculation: gathered.calculation,
  skills: gathered.facts.map(toSkill),
  recommendations: recommended.map((c) => toRecommendation(c, gathered.skills)),
  ai: toAi(ai, gathered),
});
