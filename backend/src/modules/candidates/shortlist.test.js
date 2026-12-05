import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CandidateNote,
  Organization,
  OrganizationMember,
  SavedCandidate,
  StudentProfile,
  User,
} from '@proofwork/shared/models';
import { createLogger } from '../../config/logger.js';
import { hashPassword } from '../../lib/passwords.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  seedUser,
} from '../../test/helpers.js';
import { evidenceSkills, graded, runEvidence, storedChallenge } from '../../test/evidence.js';
import { addMember, deleteAccount, makeOrg } from '../../test/organizations.js';
import { interleave } from '../../test/interleave.js';
import { createAccountDeletionService } from '../users/accountDeletion.service.js';
import { createNotesService } from './notes.service.js';
import { createShortlistService } from './shortlist.service.js';

beforeAll(async () => {
  await connectTestDb();
  await Promise.all([SavedCandidate.syncIndexes(), CandidateNote.syncIndexes()]);
});
afterAll(disconnectTestDb);
afterEach(() => vi.restoreAllMocks());

let ctx;
let skills;
let challenge;
let owner;
let recruiter;
let orgId;
beforeEach(async () => {
  await clearDb();
  skills = await evidenceSkills();
  ctx = buildTestApp();
  ({ orgId, owner } = await makeOrg(ctx));
  recruiter = await addMember(ctx, orgId, 'RECRUITER');
  challenge = await storedChallenge({ skillIds: [skills.sorting._id], title: 'zqTITLE' });
});

let people = 0;
async function candidate(name = 'Ada', { discoverable = true, passed = true } = {}) {
  people += 1;
  const user = await User.create({
    email: `zqEMAIL${people}@example.com`,
    passwordHash: 'unused',
    fullName: name,
    role: 'STUDENT',
    emailVerifiedAt: new Date(),
  });
  await StudentProfile.create({
    userId: user._id,
    headline: `${name} headline`,
    visibility: { discoverable },
  });
  if (passed) {
    await graded(user._id, challenge);
    await runEvidence();
  }
  return String(user._id);
}
const hide = (id, value = false) =>
  StudentProfile.updateOne({ userId: id }, { $set: { 'visibility.discoverable': value } });

const base = (org = orgId) => `/api/organizations/${org}`;
const save = (person, id, org) => person.client.put(`${base(org)}/saved-candidates/${id}`);
const unsave = (person, id, org) => person.client.del(`${base(org)}/saved-candidates/${id}`);
const list = (person, query = '', org) =>
  person.client.get(`${base(org)}/saved-candidates${query}`);
const notesPath = (id, org) => `${base(org)}/candidates/${id}/notes`;
const notes = (person, id, org) => person.client.get(notesPath(id, org));
const addNote = (person, id, body, org) => person.client.post(notesPath(id, org), { body });
const editNote = (person, id, noteId, body, revision, org) =>
  person.client.patch(`${notesPath(id, org)}/${noteId}`, { body, revision });
const dropNote = (person, id, noteId, org) => person.client.del(`${notesPath(id, org)}/${noteId}`);

/** A saved candidate with one note written by the recruiter. */
async function savedWithNote() {
  const id = await candidate();
  await save(owner, id);
  const note = (await addNote(recruiter, id, 'zqNOTE strong DSA')).body.data;
  return { id, note };
}

describe('shortlist', () => {
  it('is shared by the organization, and shows only permitted fields', async () => {
    const id = await candidate();
    const res = await save(recruiter, id);
    expect(res.status, JSON.stringify(res.body)).toBe(204);

    const listed = await list(owner);
    expect(listed.headers['cache-control']).toBe('no-store');
    expect(listed.body.data).toEqual([
      {
        studentId: id,
        available: true,
        savedAt: expect.any(String),
        savedBy: expect.any(String),
        noteCount: 0,
        fullName: 'Ada',
        headline: 'Ada headline',
        institution: null,
        graduationYear: null,
        skills: expect.arrayContaining([
          { name: 'sorting', slug: 'sorting', status: 'PARTIALLY_DEMONSTRATED' },
        ]),
      },
    ]);
    expect(listed.text).not.toMatch(/zqEMAIL|zqTITLE|submissionId|sourceCode/);
  });

  it('marks saved candidates in discovery, for this organization only', async () => {
    const id = await candidate();
    await save(owner, id);
    const other = (await makeOrg(ctx, { name: 'Other' })).owner;
    const saved = async (person) => [
      (await person.client.get('/api/candidates?skill=sorting&status=ASSESSED')).body.data[0].saved,
      (await person.client.get(`/api/candidates/${id}`)).body.data.saved,
    ];
    expect(await saved(owner)).toEqual([true, true]);
    expect(await saved(other)).toEqual([false, false]);
  });

  it('keeps one entry however often it is saved or removed', async () => {
    const id = await candidate();
    await save(owner, id);
    const first = await SavedCandidate.findOne().lean();
    expect((await save(recruiter, id)).status).toBe(204);
    expect(await SavedCandidate.find().lean()).toEqual([first]);
    expect((await unsave(owner, id)).status).toBe(204);
    expect((await unsave(owner, id)).status).toBe(204);
    expect(await SavedCandidate.countDocuments()).toBe(0);
    await expect(SavedCandidate.create([first, { ...first, _id: undefined }])).rejects.toThrow(
      /duplicate key/,
    );
  });

  it('pages newest first without repeating anyone', async () => {
    for (const name of ['Anu', 'Bea', 'Cat']) {
      await save(owner, await candidate(name, { passed: false }));
      ctx.clock.advance(1000);
    }
    const first = (await list(owner, '?limit=2')).body;
    expect(first.data.map((e) => e.fullName)).toEqual(['Cat', 'Bea']);
    const second = (await list(owner, `?limit=2&cursor=${first.meta.nextCursor}`)).body;
    expect(second.data.map((e) => e.fullName)).toEqual(['Anu']);
    expect(second.meta.nextCursor).toBeNull();
    expect((await list(owner, '?cursor=forged.cursor')).status).toBe(400);
  });

  it('saves only a visible student, with one answer for every other case', async () => {
    const hidden = await candidate('Hidden', { discoverable: false });
    const suspended = await candidate('Suspended');
    await User.updateOne({ _id: suspended }, { $set: { status: 'SUSPENDED' } });
    const answers = [];
    for (const id of [hidden, suspended, recruiter.id, '0123456789abcdef01234567']) {
      const res = await save(owner, id);
      expect(res.status).toBe(404);
      answers.push(res.body.error.message);
    }
    expect(new Set(answers)).toEqual(new Set(['This candidate is not available.']));
    expect(await SavedCandidate.countDocuments()).toBe(0);
  });

  it('shows nothing of a candidate who stopped being visible, and lets them be removed', async () => {
    const { id, note } = await savedWithNote();
    await hide(id);
    const listed = await list(owner);
    expect(listed.body.data).toEqual([
      { studentId: id, available: false, savedAt: expect.any(String) },
    ]);
    expect(listed.text).not.toMatch(/Ada|sorting|zqNOTE/);
    for (const res of [
      await notes(owner, id),
      await addNote(owner, id, 'more'),
      await editNote(recruiter, id, note.id, 'changed', 1),
      await dropNote(owner, id, note.id),
    ]) {
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('zqNOTE');
    }
    await hide(id, true);
    expect((await notes(owner, id)).body.data).toHaveLength(1);
    await hide(id);
    expect((await unsave(owner, id)).status).toBe(204);
  });

  it('keeps notes, out of reach, while a candidate is off the shortlist', async () => {
    const { id } = await savedWithNote();
    await unsave(owner, id);
    expect((await notes(owner, id)).status).toBe(404);
    expect(await CandidateNote.countDocuments()).toBe(1);
    await save(owner, id);
    expect((await notes(owner, id)).body.data[0].body).toBe('zqNOTE strong DSA');
  });
});

describe('notes', () => {
  it('keeps note text out of the response and logs when storing fails', async () => {
    const lines = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });
    const { id } = await savedWithNote();
    const logged = buildTestApp({ logger, env: ctx.env });
    const who = await createClient(logged.app).init();
    await who.post('/api/auth/login', { email: recruiter.user.email, password: STRONG_PASSWORD });
    const text = 'zqPRIVATENOTE not for any log';
    vi.spyOn(CandidateNote, 'create').mockRejectedValueOnce(
      Object.assign(new Error(`write failed: ${text}`), { op: { body: text } }),
    );

    const res = await addNote({ client: who }, id, text);

    expect(res.status).toBe(500);
    expect(res.text).not.toContain('zqPRIVATENOTE');
    expect(lines.join('')).toContain('Note could not be stored');
    expect(lines.join('')).not.toContain('zqPRIVATENOTE');
  });

  it('are created, edited by their author, and listed newest first', async () => {
    const { id, note } = await savedWithNote();
    expect(note).toEqual({
      id: expect.any(String),
      body: 'zqNOTE strong DSA',
      author: expect.any(String),
      mine: true,
      createdAt: expect.any(String),
      editedAt: null,
      revision: 1,
    });
    ctx.clock.advance(1000);
    await addNote(owner, id, '  Interview\r\nnext week  ');
    const edited = await editNote(recruiter, id, note.id, 'Reviewed', 1);
    expect(edited.body.data).toMatchObject({ body: 'Reviewed', revision: 2 });
    expect(edited.body.data.editedAt).not.toBeNull();
    const all = (await notes(recruiter, id)).body.data;
    expect(all.map((n) => [n.body, n.mine])).toEqual([
      ['Interview\nnext week', false],
      ['Reviewed', true],
    ]);
    expect((await list(owner)).body.data[0].noteCount).toBe(2);
  });

  it('refuses empty, oversized and unknown input', async () => {
    const id = await candidate();
    await save(owner, id);
    for (const body of ['', '   \n ', '​​', 'x'.repeat(4001), null, 7]) {
      expect((await addNote(owner, id, body)).status, String(body).slice(0, 20)).toBe(400);
    }
    expect((await owner.client.post(notesPath(id), { body: 'ok', authorId: id })).status).toBe(400);
    expect((await addNote(owner, id, 'x'.repeat(4000))).status).toBe(201);
    expect(await CandidateNote.countDocuments()).toBe(1);
  });

  it('stops at 50 for one candidate', async () => {
    const id = await candidate();
    await save(owner, id);
    await CandidateNote.insertMany(
      Array.from({ length: 50 }, () => ({
        orgId,
        studentId: id,
        body: 'n',
        createdAt: new Date(),
      })),
    );
    expect((await addNote(owner, id, 'one more')).status).toBe(409);
  });

  it('lets only the author edit, and the author or an owner delete', async () => {
    const { id, note } = await savedWithNote();
    expect((await editNote(owner, id, note.id, 'not mine', 1)).status).toBe(403);
    const mine = (await addNote(owner, id, 'from the owner')).body.data;
    expect((await dropNote(recruiter, id, mine.id)).status).toBe(403);
    expect((await dropNote(owner, id, note.id)).status).toBe(204);
    expect((await dropNote(owner, id, mine.id)).status).toBe(204);
  });

  it('never overwrite a newer edit', async () => {
    const { id, note } = await savedWithNote();
    await editNote(recruiter, id, note.id, 'second', 1);
    const stale = await editNote(recruiter, id, note.id, 'from an old tab', 1);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_REVISION');
    expect((await CandidateNote.findOne().lean()).body).toBe('second');
  });

  it('name no one who has left the organization', async () => {
    const { id } = await savedWithNote();
    await OrganizationMember.deleteOne({ userId: recruiter.id });
    expect((await notes(owner, id)).body.data[0].author).toBeNull();
    expect((await notes(recruiter, id)).status).toBe(404);
  });
});

describe('access', () => {
  it('needs a verified email on every shortlist and note route', async () => {
    const { id, note } = await savedWithNote();
    await User.updateOne({ _id: owner.id }, { $set: { emailVerifiedAt: null } });
    const responses = [
      await list(owner),
      await save(owner, id),
      await unsave(owner, id),
      await notes(owner, id),
      await addNote(owner, id, 'x'),
      await editNote(owner, id, note.id, 'x', 1),
      await dropNote(owner, id, note.id),
    ];
    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    }
    expect(await SavedCandidate.countDocuments()).toBe(1);
    expect((await CandidateNote.findOne().lean()).body).toBe('zqNOTE strong DSA');
  });

  it('answers the same for a hidden candidate with notes and without', async () => {
    const { id: noted, note } = await savedWithNote();
    const bare = await candidate('Bare');
    await save(owner, bare);
    await hide(noted);
    await hide(bare);
    const answers = async (id) => {
      const responses = [
        await notes(owner, id),
        await addNote(owner, id, 'x'),
        await editNote(owner, id, note.id, 'x', 1),
        await dropNote(owner, id, note.id),
      ];
      return responses.map((res) => [res.status, res.body.error.code, res.body.error.message]);
    };
    expect(await answers(noted)).toEqual(await answers(bare));
  });
});

describe('another organization', () => {
  it('sees and changes nothing, whichever id it names', async () => {
    const { id, note } = await savedWithNote();
    const other = await makeOrg(ctx, { name: 'Other' });
    const outsider = other.owner;
    // Naming the target organization: it doesn't exist for them.
    for (const res of [
      await list(outsider),
      await save(outsider, id),
      await unsave(outsider, id),
      await notes(outsider, id),
      await addNote(outsider, id, 'x'),
      await editNote(outsider, id, note.id, 'x', 1),
      await dropNote(outsider, id, note.id),
    ]) {
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('zqNOTE');
    }
    // Naming their own organization: its list is empty and the note isn't in it.
    expect((await list(outsider, '', other.orgId)).body.data).toEqual([]);
    expect((await notes(outsider, id, other.orgId)).status).toBe(404);
    expect((await save(outsider, id, other.orgId)).status).toBe(204);
    expect((await notes(outsider, id, other.orgId)).body.data).toEqual([]);
    expect((await editNote(outsider, id, note.id, 'x', 1, other.orgId)).status).toBe(404);
    expect((await dropNote(outsider, id, note.id, other.orgId)).status).toBe(404);
    expect((await unsave(outsider, id, other.orgId)).status).toBe(204);
    expect(await SavedCandidate.countDocuments({ orgId })).toBe(1);
    expect((await CandidateNote.findOne().lean()).body).toBe('zqNOTE strong DSA');
  });

  it('needs an approved organization', async () => {
    const id = await candidate();
    await Organization.updateOne({ _id: orgId }, { $set: { status: 'SUSPENDED' } });
    for (const res of [await list(owner), await save(owner, id), await notes(owner, id)]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ORG_NOT_ACTIVE');
    }
  });

  it('never reaches the student, their public page or discovery with a note', async () => {
    const student = await seedUser(ctx, { email: 'subject@example.com', role: 'STUDENT' });
    await StudentProfile.updateOne(
      { userId: student.id },
      { $set: { 'visibility.discoverable': true } },
      { upsert: true },
    );
    expect((await save(owner, student.id)).status).toBe(204);
    expect((await addNote(owner, student.id, 'zqNOTE about them')).status).toBe(201);

    const link = await student.client.post('/api/students/me/public-link');
    const token = link.body.data.urlPath.split('#')[1];
    const anonymous = await createClient(ctx.app).init();
    const publicPage = await anonymous.get('/api/public/profile', {
      headers: { 'X-Profile-Token': token },
    });
    expect(publicPage.status).toBe(200);

    const responses = [
      publicPage,
      await student.client.get('/api/auth/me'),
      await student.client.get('/api/students/me/profile'),
      await student.client.get('/api/evidence/me'),
      await notes(student, student.id),
      await list(student),
      await owner.client.get(`/api/candidates/${student.id}`),
      await list(owner),
    ];
    for (const res of responses) expect(res.text).not.toContain('zqNOTE');
    expect((await notes(student, student.id)).status).toBe(403);
  });
});

describe('deletion', () => {
  it('removes what was recorded about a student who deletes their account', async () => {
    const { id } = await savedWithNote();
    const keep = await candidate('Keep');
    await save(owner, keep);
    const { removeShortlistingOf } = await import('./shortlist.deletion.js');
    await removeShortlistingOf({ userId: id });
    expect(await CandidateNote.countDocuments()).toBe(0);
    expect((await SavedCandidate.find().lean()).map((e) => String(e.studentId))).toEqual([keep]);
  });

  it('forgets who a deleted recruiter was, and keeps the organization’s records', async () => {
    const id = await candidate();
    await save(recruiter, id);
    await addNote(recruiter, id, 'kept');
    expect((await deleteAccount(recruiter)).status).toBe(204);
    expect((await SavedCandidate.findOne().lean()).savedBy).toBeNull();
    expect((await CandidateNote.findOne().lean()).authorId).toBeNull();
    expect((await notes(owner, id)).body.data[0]).toMatchObject({ author: null, mine: false });
  });

  it('goes with the organization', async () => {
    const { id } = await savedWithNote();
    expect((await deleteAccount(recruiter)).status).toBe(204);
    expect((await deleteAccount(owner)).status).toBe(204);
    expect(await Organization.countDocuments()).toBe(0);
    expect(await SavedCandidate.countDocuments()).toBe(0);
    expect(await CandidateNote.countDocuments()).toBe(0);
    expect(await User.exists({ _id: id })).toBeTruthy();
  });
});

describe('concurrency', () => {
  const shortlist = () => createShortlistService({ env: ctx.env, clock: ctx.clock });
  const noteService = () => createNotesService({ clock: ctx.clock });
  const call = (promise) =>
    promise.then(
      () => 'done',
      (error) => error.code,
    );

  it('keeps one entry when two members save at once', async () => {
    const id = await candidate();
    const service = shortlist();
    const result = await interleave(
      SavedCandidate,
      'create',
      () => call(service.save(owner.id, orgId, id)),
      () => call(service.save(recruiter.id, orgId, id)),
    );
    expect([result.first, result.second]).toEqual(['done', 'done']);
    expect(await SavedCandidate.countDocuments()).toBe(1);
  });

  it('leaves nothing behind when the student deletes their account mid-save', async () => {
    const id = await candidate();
    const { removeShortlistingOf } = await import('./shortlist.deletion.js');
    const { withTransaction } = await import('../../lib/transaction.js');
    await interleave(
      SavedCandidate,
      'create',
      () => call(shortlist().save(owner.id, orgId, id)),
      () =>
        call(
          withTransaction(async (session) => {
            await removeShortlistingOf({ userId: id, session });
            await User.deleteOne({ _id: id }, { session });
          }),
        ),
    );
    expect(await User.exists({ _id: id })).toBeNull();
    expect(await SavedCandidate.countDocuments()).toBe(0);
  });

  it.each([
    ['save', SavedCandidate, (id) => shortlist().save(owner.id, orgId, id)],
    ['note', CandidateNote, (id) => noteService().create(owner.id, orgId, id, { body: 'late' })],
  ])('leaves nothing when a real account deletion overlaps a %s', async (kind, Model, write) => {
    const id = await candidate();
    await User.updateOne(
      { _id: id },
      { $set: { passwordHash: await hashPassword(STRONG_PASSWORD) } },
    );
    if (kind === 'note') await save(owner, id);
    const deletion = createAccountDeletionService({ clock: ctx.clock });

    const result = await interleave(
      Model,
      'create',
      () => call(write(id)),
      () => call(deletion.deleteAccount(id, { password: STRONG_PASSWORD })),
    );

    expect([result.first, result.second]).toEqual(['done', 'done']);
    expect(await User.exists({ _id: id })).toBeNull();
    expect(await SavedCandidate.countDocuments()).toBe(0);
    expect(await CandidateNote.countDocuments()).toBe(0);
  });

  it('refuses a note from a member removed before it commits', async () => {
    const id = await candidate();
    await save(owner, id);
    // The first user write comes just after the organization guard.
    const removal = await interleave(
      User,
      'updateOne',
      () => call(noteService().create(recruiter.id, orgId, id, { body: 'late' })),
      () => owner.client.del(`${base()}/members/${recruiter.id}`),
    );
    // The note was already under way, so the removal waited for it.
    expect(removal.finishedWhileOpen).toBe(false);
    expect(removal.first).toBe('done');
    expect(removal.second.status).toBe(204);
    expect(await call(noteService().create(recruiter.id, orgId, id, { body: 'after' }))).toBe(
      'NOT_FOUND',
    );
  });

  it('lets only one of two edits of the same revision through', async () => {
    const { id, note } = await savedWithNote();
    const edit = (body) =>
      call(noteService().update(recruiter.id, orgId, id, note.id, { body, revision: 1 }));
    const result = await interleave(
      User,
      'updateOne',
      () => edit('first'),
      () => edit('second'),
    );
    expect([result.first, result.second]).toEqual(['done', 'STALE_REVISION']);
    expect((await CandidateNote.findOne().lean()).body).toBe('first');
  });
});
