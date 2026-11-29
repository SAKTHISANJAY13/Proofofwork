import { Challenge, ChallengeVersion } from '@proofwork/shared/models';
import { CHALLENGE_STATUS, VERSION_STATE } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { challengeNotFound } from './challengeStore.js';
import { skillsById } from './listFilter.js';
import { publicExamples } from './publicExamples.js';
import { toChallengePage } from './studentSerializers.js';
import { PAGE_FIELDS, challengeArchived } from './studentQueries.service.js';

/**
 * What the submissions module may read from challenges. Nothing here loads hidden
 * tests, reference solutions or drafts.
 */

/**
 * The version a new submission is pinned to. It must be the published version the
 * student says they read: code is never moved to another one (P7-6).
 *
 * This only reads. A publish or archive committing meanwhile doesn't conflict, and
 * doesn't need to: neither reads submissions, so the submission is simply ordered
 * before it (P7-7). Submissions to one challenge therefore never queue behind each
 * other.
 */
export async function findSubmittableVersion(slug, number, session) {
  const challenge = await Challenge.findOne({ slug })
    .select('slug status currentVersionId')
    .session(session)
    .lean();
  if (!challenge || challenge.status === CHALLENGE_STATUS.DRAFT) throw challengeNotFound();
  if (challenge.status === CHALLENGE_STATUS.ARCHIVED) throw challengeArchived();
  const version = await ChallengeVersion.findOne({
    _id: challenge.currentVersionId,
    state: VERSION_STATE.PUBLISHED,
  })
    .select('number difficulty skillIds limits languages')
    .session(session)
    .lean();
  if (!version) throw challengeNotFound();
  if (version.number !== number) {
    throw new AppError(
      'CHALLENGE_UPDATED',
      409,
      'This challenge has been updated. Read the new version before submitting.',
      { currentVersion: version.number },
    );
  }
  return { challenge, version };
}

/**
 * Titles and challenge status for a list of submissions.
 * @param {{ challengeId: unknown, challengeVersionId: unknown }[]} pins
 * @returns {Promise<(pin: object) => { title: string | null, status: string | null }>}
 */
export async function describePinnedVersions(pins) {
  const [versions, challenges] = await Promise.all([
    ChallengeVersion.find({
      _id: { $in: pins.map((p) => p.challengeVersionId) },
      state: VERSION_STATE.PUBLISHED,
    })
      .select('title')
      .lean(),
    Challenge.find({ _id: { $in: pins.map((p) => p.challengeId) } })
      .select('status')
      .lean(),
  ]);
  const titles = new Map(versions.map((v) => [String(v._id), v.title]));
  const statuses = new Map(challenges.map((c) => [String(c._id), c.status]));
  return (pin) => ({
    title: titles.get(String(pin.challengeVersionId)) ?? null,
    status: statuses.get(String(pin.challengeId)) ?? null,
  });
}

/**
 * The public content of one published version, current or not, even after the
 * challenge was archived (P7-10). The caller must already have established that the
 * reader submitted against it.
 */
export async function pinnedChallengePage({ challengeId, challengeVersionId }) {
  const challenge = await Challenge.findById(challengeId)
    .select('slug status currentVersionId publishedAt')
    .lean();
  const version =
    challenge &&
    (await ChallengeVersion.findOne({
      _id: challengeVersionId,
      challengeId,
      state: VERSION_STATE.PUBLISHED,
    })
      .select(PAGE_FIELDS)
      .lean());
  if (!version) throw challengeNotFound();
  const [examples, skills] = await Promise.all([
    publicExamples(challenge._id, version),
    skillsById(version.skillIds),
  ]);
  return {
    ...toChallengePage({ challenge, version, examples, skillsById: skills }),
    status: challenge.status,
    isCurrent:
      challenge.status === CHALLENGE_STATUS.PUBLISHED &&
      String(challenge.currentVersionId) === String(version._id),
  };
}
