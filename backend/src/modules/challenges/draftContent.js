import { Skill } from '@proofwork/shared/models';
import { SKILL_KIND, SKILL_STATUS, UMBRELLA_SKILL_SLUG } from '@proofwork/shared/constants';
import { normalizeKey } from '@proofwork/shared/text';
import { AppError } from '../../lib/AppError.js';

/** The content fields an admin may write, mapped explicitly (no mass assignment). */
const TEXT_FIELDS = [
  'title',
  'difficulty',
  'statement',
  'inputFormat',
  'outputFormat',
  'constraints',
  'languages',
  'referenceSolution',
];

/** The version fields a new draft starts with when it copies a published version. */
export function copyContent(version) {
  return {
    ...Object.fromEntries(TEXT_FIELDS.map((field) => [field, version[field]])),
    skillIds: version.skillIds,
    limits: version.limits,
    tests: version.tests, // the same test records: nothing is duplicated (P6-5)
  };
}

/** What the request changes in a version. Absent fields stay as they are. */
export function contentChanges(input) {
  const set = {};
  for (const field of TEXT_FIELDS) {
    if (input[field] !== undefined) set[field] = input[field];
  }
  for (const [key, value] of Object.entries(input.limits ?? {})) {
    if (value !== undefined) set[`limits.${key}`] = value;
  }
  return set;
}

/** What lists show for a version. */
export function listingOf({ title, difficulty, skillIds }) {
  return { title, titleKey: normalizeKey(title), difficulty, skillIds };
}

/**
 * The tags to store for the chosen topics: the topics, then the umbrella skill the
 * server always adds (P6-8). A topic that was retired after it was tagged may stay
 * in a draft (publishing refuses it), but a retired topic can't be newly added.
 */
export async function skillTags(topicIds, session, alreadyTagged = []) {
  const skills = await Skill.find({ _id: { $in: topicIds } })
    .session(session)
    .lean();
  const byId = new Map(skills.map((s) => [String(s._id), s]));
  const tagged = new Set(alreadyTagged.map(String));
  for (const id of topicIds) {
    const skill = byId.get(id);
    if (!skill || skill.kind !== SKILL_KIND.TOPIC) {
      throw new AppError('VALIDATION_ERROR', 400, 'Request validation failed', [
        { path: 'topicIds', message: 'Choose topic skills from the list.' },
      ]);
    }
    if (skill.status !== SKILL_STATUS.ACTIVE && !tagged.has(id)) {
      throw new AppError('SKILL_INACTIVE', 409, `${skill.name} is retired and can't be added.`);
    }
  }
  const umbrella = await Skill.findOne({ slug: UMBRELLA_SKILL_SLUG, kind: SKILL_KIND.UMBRELLA })
    .session(session)
    .lean();
  return [...topicIds.map((id) => byId.get(id)._id), ...(umbrella ? [umbrella._id] : [])];
}
