import { Challenge, ChallengeVersion } from '@proofwork/shared/models';
import { CHALLENGE_STATUS, VERSION_STATE } from '@proofwork/shared/constants';

/**
 * What skill guidance may know about challenges: those a student can be sent to and
 * have graded now (published, with a published current version that passed
 * validation). Titles, difficulty and tags only: no statements, tests or solutions.
 */
export async function openChallenges() {
  const published = await Challenge.find(
    { status: CHALLENGE_STATUS.PUBLISHED },
    { slug: 1, currentVersionId: 1, publishedAt: 1 },
  ).lean();
  const versions = await ChallengeVersion.find(
    {
      _id: { $in: published.map((c) => c.currentVersionId) },
      state: VERSION_STATE.PUBLISHED,
      validatedAt: { $ne: null },
    },
    { number: 1, title: 1, difficulty: 1, skillIds: 1 },
  ).lean();
  const byId = new Map(versions.map((v) => [String(v._id), v]));
  return published.flatMap((challenge) => {
    const version = byId.get(String(challenge.currentVersionId));
    if (!version) return [];
    return [
      {
        challengeId: String(challenge._id),
        slug: challenge.slug,
        publishedAt: challenge.publishedAt,
        versionNumber: version.number,
        title: version.title,
        difficulty: version.difficulty,
        skillIds: version.skillIds.map(String),
      },
    ];
  });
}
