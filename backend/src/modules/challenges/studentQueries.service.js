import { Challenge, ChallengeVersion } from '@proofwork/shared/models';
import { CHALLENGE_STATUS, VERSION_STATE } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { challengeNotFound } from './challengeStore.js';
import { listingFilter, skillsById } from './listFilter.js';
import { publicExamples } from './publicExamples.js';
import { toChallengeListItem, toChallengePage } from './studentSerializers.js';

const CURSOR_SCOPE = 'challenges';

/** The version fields a challenge page is built from. The reference solution isn't one. */
export const PAGE_FIELDS =
  'number title statement inputFormat outputFormat constraints difficulty skillIds ' +
  'limits languages tests.testCaseId tests.visibility';

export const challengeArchived = () =>
  new AppError('GONE', 410, 'This challenge has been archived.');

/** What students (and everyone else signed in) can read: published challenges only. */
export function createStudentChallengeQueries({ env }) {
  return {
    /** Published challenges, newest first. Reads only the challenge documents. */
    async list({ cursor, limit, ...filters }) {
      const empty = { items: [], meta: { nextCursor: null, limit } };
      const filter = await listingFilter(filters);
      if (!filter) return empty;
      filter.status = CHALLENGE_STATUS.PUBLISHED;
      if (cursor) {
        const { sortValue, id } = decodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, cursor);
        const before = new Date(sortValue);
        filter.$or = [{ publishedAt: { $lt: before } }, { publishedAt: before, _id: { $lt: id } }];
      }
      const rows = await Challenge.find(filter)
        .select('slug listing publishedAt')
        .sort({ publishedAt: -1, _id: -1 })
        .limit(limit + 1) // one extra row says whether another page exists
        .lean();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const skills = await skillsById(page.flatMap((c) => c.listing.skillIds));
      return {
        items: page.map((c) => toChallengeListItem(c, skills)),
        meta: {
          limit,
          nextCursor:
            rows.length > limit
              ? encodeCursor(env.TOKEN_HMAC_SECRET, CURSOR_SCOPE, {
                  sortValue: last.publishedAt,
                  id: last._id,
                })
              : null,
        },
      };
    },

    /** The current published version. A draft is indistinguishable from nothing. */
    async page(slug) {
      const challenge = await Challenge.findOne({ slug })
        .select('slug status currentVersionId publishedAt')
        .lean();
      if (!challenge || challenge.status === CHALLENGE_STATUS.DRAFT) throw challengeNotFound();
      if (challenge.status === CHALLENGE_STATUS.ARCHIVED) throw challengeArchived();
      const version = await ChallengeVersion.findOne({
        _id: challenge.currentVersionId,
        state: VERSION_STATE.PUBLISHED,
      })
        .select(PAGE_FIELDS)
        .lean();
      if (!version) throw challengeNotFound();
      const [examples, skills] = await Promise.all([
        publicExamples(challenge._id, version),
        skillsById(version.skillIds),
      ]);
      return toChallengePage({ challenge, version, examples, skillsById: skills });
    },
  };
}
