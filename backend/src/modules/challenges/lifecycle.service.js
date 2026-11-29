import { ChallengeVersion, Skill } from '@proofwork/shared/models';
import { AUDIT_ACTIONS, CHALLENGE_STATUS, VERSION_STATE } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { lockActiveSkill } from '../../lib/skillGuard.js';
import { withTransaction } from '../../lib/transaction.js';
import {
  conflict,
  deleteDraftVersion,
  deleteUnpublishedChallenge,
  deleteUnreferencedTestCases,
  guardChallenge,
  insertVersion,
  recordChallengeAudit,
  updateChallenge,
  updateDraft,
  withDraft,
} from './challengeStore.js';
import { copyContent, listingOf } from './draftContent.js';
import { publishIssues } from './publishChecks.js';

const notPublishable = (issues) =>
  new AppError('NOT_PUBLISHABLE', 409, "This draft isn't ready to publish.", issues);

const archived = () => conflict("An archived challenge can't be changed.");

/**
 * The challenge lifecycle (P6-5, P6-9):
 *   DRAFT ─publish→ PUBLISHED ─new draft, publish→ PUBLISHED (next version)
 *   PUBLISHED ─archive→ ARCHIVED (one way) · a never-published challenge ─delete→ gone
 * Every action is one transaction behind the challenge guard.
 */
export function createChallengeLifecycle({ clock = systemClock } = {}) {
  /** Run an action in a transaction that holds the guard. */
  const guarded = (challengeId, revision, fn) =>
    withTransaction(async (session) =>
      fn({ challenge: await guardChallenge(challengeId, revision, session), session }),
    );

  const audit = (session, action, challengeId, actor, details) =>
    recordChallengeAudit(session, { action, challengeId, actor, details, at: clock.now() });

  return {
    /** Freeze the draft and make it the version students see. */
    publish(actor, challengeId, { revision, changeNote }) {
      return withDraft(challengeId, revision, async ({ challenge, draft, session }) => {
        const skills = await Skill.find({ _id: { $in: draft.skillIds } })
          .session(session)
          .lean();
        const issues = publishIssues(draft, skills);
        if (issues.length) throw notPublishable(issues);

        const now = clock.now();
        await updateDraft(
          draft._id,
          { state: VERSION_STATE.PUBLISHED, publishedAt: now, changeNote: changeNote ?? null },
          session,
        );
        await updateChallenge(
          challenge._id,
          {
            status: CHALLENGE_STATUS.PUBLISHED,
            currentVersionId: draft._id,
            draftVersionId: null,
            listing: listingOf(draft),
            publishedAt: challenge.publishedAt ?? now,
          },
          session,
        );
        await audit(session, AUDIT_ACTIONS.CHALLENGE_PUBLISHED, challenge._id, actor, {
          version: draft.number,
        });
        // Last, so no publication commits after one of its skills was retired.
        for (const skillId of draft.skillIds) {
          if (!(await lockActiveSkill(skillId, session))) {
            throw notPublishable([{ path: 'topicIds', message: 'Remove retired skills.' }]);
          }
        }
      });
    },

    /** Start the next version as a copy of the published one. */
    startDraft(actor, challengeId, { revision }) {
      return guarded(challengeId, revision, async ({ challenge, session }) => {
        if (challenge.status === CHALLENGE_STATUS.ARCHIVED) throw archived();
        if (challenge.draftVersionId) throw conflict('This challenge already has a draft.');
        const current = await ChallengeVersion.findById(challenge.currentVersionId)
          .select('+referenceSolution')
          .session(session)
          .lean();
        const number = current.number + 1;
        const draft = new ChallengeVersion({
          ...copyContent(current),
          challengeId: challenge._id,
          number,
        });
        await insertVersion(draft.toObject(), session);
        await updateChallenge(
          challenge._id,
          { draftVersionId: draft._id, latestVersionNumber: number },
          session,
        );
        await audit(session, AUDIT_ACTIONS.CHALLENGE_VERSION_CREATED, challenge._id, actor, {
          version: number,
        });
      });
    },

    /** Throw away an unpublished new version. The published one stays as it was. */
    discardDraft(actor, challengeId, { revision }) {
      return withDraft(challengeId, revision, async ({ challenge, draft, session }) => {
        if (challenge.status === CHALLENGE_STATUS.DRAFT) {
          throw conflict('This is the only version. Delete the challenge instead.');
        }
        await deleteDraftVersion(draft._id, session);
        await deleteUnreferencedTestCases(
          challenge._id,
          draft.tests.map((t) => t.testCaseId),
          session,
        );
        await updateChallenge(
          challenge._id,
          { draftVersionId: null, latestVersionNumber: draft.number - 1 },
          session,
        );
        await audit(session, AUDIT_ACTIONS.CHALLENGE_DRAFT_DISCARDED, challenge._id, actor, {
          version: draft.number,
        });
      });
    },

    /** Withdraw a published challenge. Every version is kept; there is no way back. */
    archive(actor, challengeId, { revision }) {
      return guarded(challengeId, revision, async ({ challenge, session }) => {
        if (challenge.status !== CHALLENGE_STATUS.PUBLISHED) {
          throw conflict('Only a published challenge can be archived.');
        }
        if (challenge.draftVersionId) throw conflict('Publish or discard the draft first.');
        await updateChallenge(
          challenge._id,
          { status: CHALLENGE_STATUS.ARCHIVED, archivedAt: clock.now() },
          session,
        );
        await audit(session, AUDIT_ACTIONS.CHALLENGE_ARCHIVED, challenge._id, actor, {
          version: challenge.latestVersionNumber,
        });
      });
    },

    /** Delete a challenge that was never published, with its draft and tests. */
    remove(actor, challengeId, { revision }) {
      return guarded(challengeId, revision, async ({ challenge, session }) => {
        if (challenge.status !== CHALLENGE_STATUS.DRAFT) {
          throw conflict('Only a challenge that was never published can be deleted.');
        }
        await deleteUnpublishedChallenge(challenge._id, session);
        await audit(session, AUDIT_ACTIONS.CHALLENGE_DELETED, challenge._id, actor, {});
      });
    },
  };
}
