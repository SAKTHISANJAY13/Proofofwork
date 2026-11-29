import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import {
  AUDIT_ACTIONS,
  CHALLENGE_LIMITS as LIMITS,
  CHALLENGE_STATUS,
  TEST_VISIBILITY,
} from '@proofwork/shared/constants';
import { sha256 } from '@proofwork/shared/crypto';
import { slugify } from '@proofwork/shared/text';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { withTransaction } from '../../lib/transaction.js';
import {
  conflict,
  deleteUnreferencedTestCases,
  insertChallenge,
  insertTestCase,
  insertVersion,
  recordChallengeAudit,
  testCaseNotFound,
  updateChallenge,
  updateDraft,
  withDraft,
} from './challengeStore.js';
import { contentChanges, listingOf, skillTags } from './draftContent.js';

const SLUG_ATTEMPTS = 5;

const slugTaken = () => conflict('Another challenge already uses this address.');
const isDuplicateSlug = (err) => err?.code === 11000 && Boolean(err.keyPattern?.slug);
const testLimit = (message) => new AppError('TEST_LIMIT', 409, message);

function slugFrom(title) {
  // A title with no Latin letters or digits produces an empty slug.
  return (
    slugify(title)
      .slice(0, LIMITS.SLUG_MAX - 10)
      .replace(/-+$/, '') || 'challenge'
  );
}

/** Refuse a test that doesn't fit beside the others in a draft. */
export function checkFits(others, ref) {
  if (others.length >= LIMITS.TESTS_MAX) {
    throw testLimit(`A challenge can have at most ${LIMITS.TESTS_MAX} test cases.`);
  }
  if (
    ref.visibility === TEST_VISIBILITY.PUBLIC &&
    others.filter((t) => t.visibility === TEST_VISIBILITY.PUBLIC).length >= LIMITS.PUBLIC_TESTS_MAX
  ) {
    throw testLimit(`A challenge can have at most ${LIMITS.PUBLIC_TESTS_MAX} public test cases.`);
  }
  const total = others.reduce((sum, t) => sum + t.inputBytes, ref.inputBytes);
  if (total > LIMITS.TOTAL_INPUT_BYTES_MAX) {
    throw testLimit('Together the test inputs can be at most 20 MB.');
  }
  if (others.some((t) => t.inputHash === ref.inputHash)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Request validation failed', [
      { path: 'input', message: 'Another test case already has this input.' },
    ]);
  }
}

/** Insert a test record and return the reference a version holds to it. */
async function storeTest(challengeId, others, test, session) {
  const ref = {
    visibility: test.visibility,
    inputHash: sha256(test.input),
    inputBytes: Buffer.byteLength(test.input),
    outputBytes: Buffer.byteLength(test.expectedOutput),
  };
  checkFits(others, ref);
  const record = await insertTestCase(
    {
      challengeId,
      visibility: test.visibility,
      input: test.input,
      expectedOutput: test.expectedOutput,
      explanation: test.explanation ?? null,
    },
    session,
  );
  return { testCaseId: record._id, ...ref };
}

/**
 * Creating challenges and editing drafts. Published versions are never touched here.
 * `actor` is {id, role}; it appears only in the audit log.
 */
export function createChallengeAuthoring({ clock = systemClock } = {}) {
  /**
   * One change to a draft's test list. `change` receives the current references and
   * returns the new ones plus what to audit; records dropped from the list are
   * deleted if no version uses them.
   */
  function changeTests(actor, challengeId, revision, change) {
    return withDraft(challengeId, revision, async ({ challenge, draft, session }) => {
      const { tests, audit, result } = await change(draft.tests, session);
      await updateDraft(draft._id, { tests }, session);
      const kept = new Set(tests.map((t) => String(t.testCaseId)));
      const dropped = draft.tests.map((t) => t.testCaseId).filter((id) => !kept.has(String(id)));
      await deleteUnreferencedTestCases(challenge._id, dropped, session);
      await recordChallengeAudit(session, {
        action: AUDIT_ACTIONS.CHALLENGE_TESTS_CHANGED,
        challengeId: challenge._id,
        actor,
        details: { version: draft.number, ...audit },
        at: clock.now(),
      });
      return result;
    });
  }

  const indexOfTest = (tests, testId) => {
    const index = tests.findIndex((t) => String(t.testCaseId) === testId);
    if (index === -1) throw testCaseNotFound();
    return index;
  };

  return {
    /** A new challenge with draft version 1. Returns its id. */
    async create(actor, input) {
      const base = input.slug ?? slugFrom(input.title);
      for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
        const slug = attempt === 0 ? base : `${base}-${randomBytes(3).toString('hex')}`;
        try {
          return await withTransaction(async (session) => {
            const challengeId = new mongoose.Types.ObjectId();
            const versionId = new mongoose.Types.ObjectId();
            const version = {
              _id: versionId,
              challengeId,
              number: 1,
              ...contentChanges({ ...input, limits: undefined }),
              ...(input.limits && { limits: input.limits }),
              skillIds: await skillTags(input.topicIds ?? [], session),
            };
            await insertVersion(version, session);
            await insertChallenge(
              { _id: challengeId, slug, draftVersionId: versionId, listing: listingOf(version) },
              session,
            );
            await recordChallengeAudit(session, {
              action: AUDIT_ACTIONS.CHALLENGE_CREATED,
              challengeId,
              actor,
              details: { version: 1 },
              at: clock.now(),
            });
            return String(challengeId);
          });
        } catch (err) {
          if (!isDuplicateSlug(err)) throw err;
          if (input.slug) throw slugTaken(); // an address the admin chose isn't changed
        }
      }
      throw slugTaken();
    },

    /** Edit the draft's content; before the first publication also the address. */
    async editDraft(actor, challengeId, { revision, ...input }) {
      try {
        await withDraft(challengeId, revision, async ({ challenge, draft, session }) => {
          const published = challenge.status !== CHALLENGE_STATUS.DRAFT;
          if (published && input.slug !== undefined && input.slug !== challenge.slug) {
            throw conflict("The address can't change once a challenge has been published.");
          }
          if (
            published &&
            input.difficulty !== undefined &&
            input.difficulty !== draft.difficulty
          ) {
            throw conflict(
              "The difficulty can't change once published. Archive this challenge and create a new one.",
            );
          }
          const set = contentChanges(input);
          if (input.topicIds !== undefined) {
            set.skillIds = await skillTags(input.topicIds, session, draft.skillIds);
          }
          if (Object.keys(set).length) await updateDraft(draft._id, set, session);
          if (!published) {
            await updateChallenge(
              challenge._id,
              {
                ...(input.slug !== undefined && { slug: input.slug }),
                listing: listingOf({ ...draft, ...set }),
              },
              session,
            );
          }
        });
      } catch (err) {
        if (isDuplicateSlug(err)) throw slugTaken();
        throw err;
      }
    },

    /** Returns the new test case's id. */
    addTest(actor, challengeId, { revision, ...test }) {
      return changeTests(actor, challengeId, revision, async (tests, session) => {
        const ref = await storeTest(challengeId, tests, test, session);
        const testCaseId = String(ref.testCaseId);
        return {
          tests: [...tests, ref],
          audit: { change: 'added', testCaseId, visibility: ref.visibility },
          result: testCaseId,
        };
      });
    },

    /**
     * Replace a test case: a new record takes its place in the draft, because records
     * are never updated. Returns the new id.
     */
    replaceTest(actor, challengeId, testId, { revision, ...test }) {
      return changeTests(actor, challengeId, revision, async (tests, session) => {
        const index = indexOfTest(tests, testId);
        const others = tests.toSpliced(index, 1);
        const ref = await storeTest(challengeId, others, test, session);
        const testCaseId = String(ref.testCaseId);
        return {
          tests: tests.with(index, ref),
          audit: {
            change: 'replaced',
            testCaseId,
            replacedId: testId,
            visibility: ref.visibility,
          },
          result: testCaseId,
        };
      });
    },

    removeTest(actor, challengeId, testId, { revision }) {
      return changeTests(actor, challengeId, revision, async (tests) => {
        const index = indexOfTest(tests, testId);
        return {
          tests: tests.toSpliced(index, 1),
          audit: { change: 'removed', testCaseId: testId, visibility: tests[index].visibility },
        };
      });
    },

    /** `testIds` must be exactly the draft's tests, in the new order. */
    reorderTests(actor, challengeId, { revision, testIds }) {
      return changeTests(actor, challengeId, revision, async (tests) => {
        const byId = new Map(tests.map((t) => [String(t.testCaseId), t]));
        const ordered = testIds.map((id) => byId.get(id)).filter(Boolean);
        if (testIds.length !== tests.length || new Set(ordered).size !== tests.length) {
          throw new AppError('VALIDATION_ERROR', 400, 'Request validation failed', [
            { path: 'testIds', message: 'List every test case of the draft exactly once.' },
          ]);
        }
        return { tests: ordered, audit: { change: 'reordered' } };
      });
    },
  };
}
