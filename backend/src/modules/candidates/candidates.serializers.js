/**
 * What an employer sees of a discoverable student (allow-list). No email, no ids of
 * work, no attempts, scores, failed challenges or code (docs/api-contracts.md §10).
 */
import { SKILL_KIND } from '@proofwork/shared/constants';
import { isStale, requirementsFor } from '@proofwork/shared/evidence';
import { PUBLIC_DISCLAIMER } from '../students/students.serializers.js';

const toEducation = (e) =>
  e
    ? {
        institution: e.institution ?? null,
        degree: e.degree ?? null,
        fieldOfStudy: e.fieldOfStudy ?? null,
        graduationYear: e.graduationYear ?? null,
      }
    : null;

const toSkillName = (skill) => ({
  name: skill.name,
  slug: skill.slug,
  category: skill.category,
});

/** `saved`: on the shortlist of the caller's own organization. */
export const toSearchResult = ({ studentId, user, profile }, matchedSkills, saved) => ({
  saved,
  studentId: String(studentId),
  fullName: user.fullName,
  headline: profile.headline ?? null,
  institution: profile.education?.institution ?? null,
  graduationYear: profile.education?.graduationYear ?? null,
  matchedSkills,
});

export const toMatchedSkill = (skill, row, status) => ({
  ...toSkillName(skill),
  status,
  uniquePassed: row.uniquePassed,
  lastAssessedAt: row.lastAssessedAt,
});

export function toCandidateSkill({ skill, claimed, standing, now }) {
  const { row, rules, available, status } = standing;
  return {
    ...toSkillName(skill),
    claimed,
    status,
    available,
    // Why the status is what it is: the same list the student sees (P11-2).
    requirements:
      skill.kind === SKILL_KIND.CLAIM_ONLY ? [] : requirementsFor({ facts: row, available, rules }),
    evidence: row
      ? {
          assessed: row.uniqueAssessed,
          passed: row.uniquePassed,
          passedMediumOrHard: row.passedMediumOrHard,
          passedByDifficulty: {
            EASY: row.byDifficulty.EASY.passed,
            MEDIUM: row.byDifficulty.MEDIUM.passed,
            HARD: row.byDifficulty.HARD.passed,
          },
          lastAssessedAt: row.lastAssessedAt,
          stale: isStale(row.lastAssessedAt, now, rules),
        }
      : null,
  };
}

export function toCandidate({ studentId, user, profile, skills, saved }) {
  return {
    saved,
    studentId: String(studentId),
    fullName: user.fullName,
    headline: profile.headline ?? null,
    bio: profile.bio ?? null,
    location: profile.location ?? null,
    education: toEducation(profile.education),
    links: {
      github: profile.links?.github ?? null,
      linkedin: profile.links?.linkedin ?? null,
      portfolio: profile.links?.portfolio ?? null,
    },
    skills,
    disclaimer: PUBLIC_DISCLAIMER,
  };
}

export const toPassedChallenge = (contribution, label) => ({
  title: label.title,
  difficulty: contribution.difficulty,
  versionNumber: contribution.versionNumber,
  passedAt: contribution.firstPassedAt,
});
