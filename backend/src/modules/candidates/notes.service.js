import { CandidateNote } from '@proofwork/shared/models';
import { ORG_ROLES, SHORTLIST_LIMITS } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { visibleStudent } from '../students/candidateAccess.js';
import { memberNames } from './memberNames.js';
import { asActiveMember, assertSaved, lockCandidate, unavailable } from './shortlist.access.js';
import { toNoteView } from './shortlist.serializers.js';

const noteNotFound = () => new AppError('NOT_FOUND', 404, 'Note not found.');
const forbidden = (message) => new AppError('FORBIDDEN', 403, message);

/**
 * A database error can quote the document being written, and so the note. Only its
 * kind goes any further (to the log).
 */
async function withoutText(write) {
  try {
    return await write();
  } catch (err) {
    if (err instanceof AppError) throw err;
    const kind = [err?.name ?? 'Error', err?.code].filter(Boolean).join(' ');
    // eslint-disable-next-line preserve-caught-error -- the cause holds the values
    throw new Error(`Note could not be stored (${kind})`);
  }
}

/**
 * Private notes. They can be read or changed only while the candidate is on the
 * organization's shortlist and may be seen.
 */
export function createNotesService({ clock = systemClock } = {}) {
  async function view(orgId, viewerId, notes) {
    const names = await memberNames(
      orgId,
      notes.map((n) => n.authorId),
    );
    return notes.map((n) =>
      toNoteView(n, { author: names.get(String(n.authorId)) ?? null, viewerId }),
    );
  }

  /** A write about a saved, visible candidate. */
  const aboutCandidate = (userId, orgId, studentId, write) =>
    asActiveMember(userId, orgId, async (session, membership) => {
      await lockCandidate(studentId, session);
      await assertSaved(orgId, studentId, session);
      return write(session, membership);
    });

  async function find(orgId, studentId, noteId, session) {
    const note = await CandidateNote.findOne({ _id: noteId, orgId, studentId })
      .session(session)
      .lean();
    if (!note) throw noteNotFound();
    return note;
  }

  return {
    /** Newest first; at most NOTES_PER_CANDIDATE, so there are no pages. */
    async list(userId, orgId, studentId) {
      if (!(await visibleStudent(studentId))) throw unavailable();
      await assertSaved(orgId, studentId);
      const notes = await CandidateNote.find({ orgId, studentId })
        .sort({ createdAt: -1, _id: -1 })
        .lean();
      return view(orgId, userId, notes);
    },

    async create(userId, orgId, studentId, { body }) {
      const created = await withoutText(() =>
        aboutCandidate(userId, orgId, studentId, async (session) => {
          const count = await CandidateNote.countDocuments({ orgId, studentId }).session(session);
          if (count >= SHORTLIST_LIMITS.NOTES_PER_CANDIDATE) {
            throw new AppError(
              'CONFLICT',
              409,
              `A candidate can have at most ${SHORTLIST_LIMITS.NOTES_PER_CANDIDATE} notes.`,
            );
          }
          const [note] = await CandidateNote.create(
            [{ orgId, studentId, authorId: userId, body, createdAt: clock.now() }],
            { session },
          );
          return note.toObject();
        }),
      );
      return (await view(orgId, userId, [created]))[0];
    },

    /** The author only, and only the revision they read. */
    async update(userId, orgId, studentId, noteId, { body, revision }) {
      const updated = await withoutText(() =>
        aboutCandidate(userId, orgId, studentId, async (session) => {
          const note = await find(orgId, studentId, noteId, session);
          if (String(note.authorId) !== String(userId)) {
            throw forbidden('Only the author can edit a note.');
          }
          if (note.revision !== revision) {
            throw new AppError(
              'STALE_REVISION',
              409,
              'This note changed since you opened it. Check the newer text first.',
            );
          }
          return CandidateNote.findOneAndUpdate(
            { _id: noteId, orgId, revision },
            { $set: { body, editedAt: clock.now() }, $inc: { revision: 1 } },
            { session, returnDocument: 'after' },
          ).lean();
        }),
      );
      return (await view(orgId, userId, [updated]))[0];
    },

    /** The author, or an owner of the organization. */
    async remove(userId, orgId, studentId, noteId) {
      await aboutCandidate(userId, orgId, studentId, async (session, membership) => {
        const note = await find(orgId, studentId, noteId, session);
        const own = String(note.authorId) === String(userId);
        if (!own && membership.role !== ORG_ROLES.OWNER) {
          throw forbidden('Only the author or an owner can delete a note.');
        }
        await CandidateNote.deleteOne({ _id: noteId, orgId }, { session });
      });
    },
  };
}
