/**
 * Everything a model is ever sent about a student, built field by field (A6). Skill
 * names and counts, challenge titles, difficulty, tags and past outcomes. No name,
 * email, profile text, id, statement or source code can get in by being added to a
 * record elsewhere.
 */
import { createHash } from 'node:crypto';

const HISTORY_MAX = 20;
const TITLE_MAX = 120;

/** The newest challenges the student has a result for, once each. */
export function recentAttempts(rows, slugById) {
  const byChallenge = new Map();
  for (const { skillId, contributions } of rows.values()) {
    for (const c of contributions) {
      const id = String(c.challengeId);
      const entry = byChallenge.get(id) ?? { ...c, id, skills: new Set() };
      const slug = slugById.get(String(skillId));
      if (slug) entry.skills.add(slug);
      byChallenge.set(id, entry);
    }
  }
  return [...byChallenge.values()]
    .sort((a, b) => b.completedAt - a.completedAt || a.id.localeCompare(b.id))
    .slice(0, HISTORY_MAX);
}

/**
 * @returns {{ input: object, refs: Map<string, object>, skillSlugs: Set<string> }}
 *   `refs` maps the opaque names the model sees back to candidates
 */
export function buildModelInput({ facts, candidates, attempts, labels, slugById }) {
  const refs = new Map(candidates.map((candidate, i) => [`c${i + 1}`, candidate]));
  const wanted = new Set(candidates.map((c) => c.focus.slug));
  const skills = facts
    .filter((f) => f.claimed || f.assessed > 0 || wanted.has(f.slug))
    .map((f) => ({
      skill: f.slug,
      name: f.name,
      group: f.group,
      claimed: f.claimed,
      assessed: f.assessed,
      passed: f.passed,
      availableChallenges: f.available,
      unmetRequirements: f.status ? f.unmet.map((r) => r.key) : [],
    }));
  const input = {
    skills,
    attempts: attempts.map((a) => ({
      title: String(labels.get(String(a.challengeVersionId))?.title ?? '').slice(0, TITLE_MAX),
      difficulty: a.difficulty,
      passed: a.passed,
      attempts: a.attempts,
      skills: [...a.skills].sort(),
    })),
    candidates: [...refs].map(([ref, c]) => ({
      ref,
      title: c.title.slice(0, TITLE_MAX),
      difficulty: c.difficulty,
      skills: c.skillIds
        .map((id) => slugById.get(id))
        .filter(Boolean)
        .sort(),
      focus: c.focus.slug,
      previouslyAttempted: c.previouslyAttempted,
    })),
  };
  return { input, refs, skillSlugs: new Set(skills.map((s) => s.skill)) };
}

/**
 * What an analysis was made from. Anything that would change the answer changes
 * this, so staleness needs no invalidation hooks.
 */
export const fingerprintOf = (parts) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
