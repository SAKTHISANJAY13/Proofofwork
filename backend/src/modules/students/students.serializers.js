import { SKILL_CATEGORIES } from '@proofwork/shared/constants';
import { computeCompletion } from './completion.js';

const EMPTY_LINKS = { github: null, linkedin: null, portfolio: null };

/** The student's OWN view of their profile (allow-list). Never used for public output. */
export function toOwnProfileView({ user, profile, claimsCount }) {
  const e = profile?.education;
  return {
    fullName: user.fullName,
    email: user.email,
    emailVerified: Boolean(user.emailVerifiedAt),
    headline: profile?.headline ?? null,
    bio: profile?.bio ?? null,
    location: profile?.location ?? null,
    education: e
      ? {
          institution: e.institution ?? null,
          degree: e.degree ?? null,
          fieldOfStudy: e.fieldOfStudy ?? null,
          graduationYear: e.graduationYear ?? null,
        }
      : null,
    links: { ...EMPTY_LINKS, ...pickLinks(profile?.links) },
    visibility: {
      discoverable: Boolean(profile?.visibility?.discoverable),
      publicLink: {
        active: Boolean(profile?.publicLink),
        createdAt: profile?.publicLink?.createdAt ?? null,
      },
    },
    completion: computeCompletion({ profile, claimsCount }),
    updatedAt: profile?.updatedAt ?? null,
  };
}

function pickLinks(links) {
  if (!links) return {};
  return {
    github: links.github ?? null,
    linkedin: links.linkedin ?? null,
    portfolio: links.portfolio ?? null,
  };
}

export const PUBLIC_DISCLAIMER =
  'Claimed skills are self-reported. Other labels come from automatic grading of coding ' +
  'challenges that is not proctored: ProofWork does not verify who wrote the code.';

/**
 * The PUBLIC view (shared link). Built field by field from an explicit allow-list:
 * no email, no ids, no visibility settings, no timestamps, no account status.
 * Location appears only if the student provided it (P4-6).
 */
export function toPublicProfileView({ user, profile, skills, statuses }) {
  const e = profile.education;
  const order = (s) => SKILL_CATEGORIES.indexOf(s.category);
  return {
    fullName: user.fullName,
    headline: profile.headline ?? null,
    bio: profile.bio ?? null,
    location: profile.location ?? null,
    education: e
      ? {
          institution: e.institution ?? null,
          degree: e.degree ?? null,
          fieldOfStudy: e.fieldOfStudy ?? null,
          graduationYear: e.graduationYear ?? null,
        }
      : null,
    links: { ...EMPTY_LINKS, ...pickLinks(profile.links) },
    claimedSkills: [...skills]
      .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name))
      .map((s) => ({
        name: s.name,
        category: s.category,
        evidenceStatus: statuses.get(String(s._id)),
      })),
    disclaimer: PUBLIC_DISCLAIMER,
  };
}
