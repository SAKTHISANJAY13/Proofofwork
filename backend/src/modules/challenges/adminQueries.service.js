import {
  AuditLog,
  Challenge,
  ChallengeTestCase,
  ChallengeValidation,
  ChallengeVersion,
} from '@proofwork/shared/models';
import { AUDIT_TARGET_TYPES, CHALLENGE_LIMITS } from '@proofwork/shared/constants';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { challengeNotFound, testCaseNotFound } from './challengeStore.js';
import {
  toAdminChallengeDetail,
  toAdminChallengeSummary,
  toAdminTestCase,
  toAdminVersion,
} from './challenges.serializers.js';
import { listingFilter, skillsById } from './listFilter.js';
import { publishIssues } from './publishChecks.js';

const CURSOR_SCOPE = 'admin-challenges';
const HISTORY_LIMIT = 100;

/** The first characters of each test's data, cut by the database, not loaded whole. */
async function testPreviews(versions) {
  const ids = versions.flatMap((v) => v.tests.map((t) => t.testCaseId));
  const start = (field) => ({ $substrCP: [field, 0, CHALLENGE_LIMITS.PREVIEW_CHARS] });
  const rows = await ChallengeTestCase.aggregate([
    { $match: { _id: { $in: ids } } },
    {
      $project: {
        explanation: 1,
        inputPreview: start('$input'),
        outputPreview: start('$expectedOutput'),
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

/** The newest check of each version, by version id. */
async function latestValidations(versions) {
  const latest = await Promise.all(
    versions.map((v) =>
      ChallengeValidation.findOne({ challengeVersionId: v._id }).sort({ finishedAt: -1 }).lean(),
    ),
  );
  return new Map(latest.filter(Boolean).map((r) => [String(r.challengeVersionId), r]));
}

async function versionViews(versions) {
  const [skills, previews, validations] = await Promise.all([
    skillsById(versions.flatMap((v) => v.skillIds)),
    testPreviews(versions),
    latestValidations(versions),
  ]);
  return {
    skills,
    view: (v) =>
      toAdminVersion(v, {
        skillsById: skills,
        previews,
        validation: validations.get(String(v._id)),
      }),
  };
}

/** What administrators read. Includes hidden data, so only admin routes use it. */
export function createAdminChallengeQueries({ env }) {
  return {
    /** All challenges in any status, newest first. */
    async list({ status, cursor, limit, ...filters }) {
      const empty = { items: [], meta: { nextCursor: null, limit } };
      const filter = await listingFilter(filters);
      if (!filter) return empty;
      if (status) filter.status = status;
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, cursor);
        const before = new Date(sortValue);
        filter.$or = [{ createdAt: { $lt: before } }, { createdAt: before, _id: { $lt: id } }];
      }
      const rows = await Challenge.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1) // one extra row says whether another page exists
        .lean();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const skills = await skillsById(page.flatMap((c) => c.listing.skillIds));
      return {
        items: page.map((c) => toAdminChallengeSummary(c, skills)),
        meta: {
          limit,
          nextCursor:
            rows.length > limit
              ? encodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, {
                  sortValue: last.createdAt,
                  id: last._id,
                })
              : null,
        },
      };
    },

    async detail(challengeId) {
      // The challenge first: if it changes while the rest is read, the revision sent
      // back is the older one, and the next write is refused rather than overwriting.
      const challenge = await Challenge.findById(challengeId).lean();
      if (!challenge) throw challengeNotFound();
      const [versions, history] = await Promise.all([
        ChallengeVersion.find({ challengeId })
          .select('+referenceSolution')
          .sort({ number: -1 })
          .lean(),
        AuditLog.find({ targetType: AUDIT_TARGET_TYPES.CHALLENGE, targetId: challengeId })
          .sort({ at: -1, _id: -1 })
          .limit(HISTORY_LIMIT)
          .lean(),
      ]);
      const byId = (id) => versions.find((v) => String(v._id) === String(id));
      const draft = byId(challenge.draftVersionId);
      const current = byId(challenge.currentVersionId);
      const { skills, view } = await versionViews([draft, current].filter(Boolean));
      const listed = await skillsById(challenge.listing.skillIds);
      return toAdminChallengeDetail({
        challenge,
        skillsById: new Map([...listed, ...skills]),
        draft: draft ? view(draft) : null,
        current: current ? view(current) : null,
        versions,
        publishIssues: draft
          ? publishIssues(draft, draft.skillIds.map((id) => skills.get(String(id))).filter(Boolean))
          : null,
        history,
      });
    },

    async version(challengeId, number) {
      const version = await ChallengeVersion.findOne({ challengeId, number })
        .select('+referenceSolution')
        .lean();
      if (!version) throw challengeNotFound();
      const { view } = await versionViews([version]);
      return view(version);
    },

    /** One whole test case, only through a version of this challenge that uses it. */
    async testCase(challengeId, number, testCaseId) {
      const used = await ChallengeVersion.exists({
        challengeId,
        number,
        'tests.testCaseId': testCaseId,
      });
      const testCase =
        used &&
        (await ChallengeTestCase.findOne({ _id: testCaseId, challengeId })
          .select('+input +expectedOutput')
          .lean());
      if (!testCase) throw testCaseNotFound();
      return toAdminTestCase(testCase);
    },
  };
}
