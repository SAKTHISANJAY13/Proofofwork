import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import {
  AuditLog,
  CandidateNote,
  Evaluation,
  SavedCandidate,
  EvidenceRebuild,
  EvidenceState,
  RefreshToken,
  Session,
  Skill,
  SkillEvidence,
  SkillInsight,
  StudentProfile,
  StudentSkill,
  Submission,
  User,
} from '@proofwork/shared/models';
import { claimSubmission, settleSubmission } from '@proofwork/shared/submissions';
import { createSubmission, evaluationData } from '../../test/submissions.js';
import { queuedFor, runEvidence, storedVersion } from '../../test/evidence.js';
import { createEvidenceRebuild } from '../evidence/rebuild.service.js';
import { hashPassword } from '../../lib/passwords.js';
import {
  STRONG_PASSWORD,
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import { ACCOUNT_DELETION_STEPS } from './accountDeletion.service.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(clearDb);

const del = (client, body = { password: STRONG_PASSWORD, confirm: 'DELETE' }) =>
  client.del('/api/users/me', body);

/** Every document in every collection, as one string (ObjectIds become hex strings). */
async function dumpDatabase() {
  const collections = await mongoose.connection.db.listCollections().toArray();
  const out = [];
  for (const { name } of collections) {
    out.push(JSON.stringify(await mongoose.connection.db.collection(name).find().toArray()));
  }
  return out.join('\n');
}

describe('account deletion (D-*)', () => {
  it('D-01 wrong password → 401, nothing deleted or revoked', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'd1@example.com' });
    const res = await del(client, { password: 'not my password!!', confirm: 'DELETE' });
    expect(res.status).toBe(401);
    expect(await User.countDocuments()).toBe(1);
    expect(await Session.countDocuments({ revokedAt: null })).toBe(1);
  });

  it('D-02 missing or wrong confirmation → 400', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'd2@example.com' });
    expect((await del(client, { password: STRONG_PASSWORD })).status).toBe(400);
    expect((await del(client, { password: STRONG_PASSWORD, confirm: 'delete' })).status).toBe(400);
    expect(await User.countDocuments()).toBe(1);
  });

  it('D-03 admins cannot delete themselves through the API', async () => {
    const ctx = buildTestApp();
    await User.create({
      email: 'admin@example.com',
      passwordHash: await hashPassword(STRONG_PASSWORD),
      fullName: 'Admin',
      role: 'ADMIN',
      emailVerifiedAt: new Date(),
    });
    const admin = await createClient(ctx.app).init();
    await admin.post('/api/auth/login', { email: 'admin@example.com', password: STRONG_PASSWORD });
    const res = await del(admin);
    expect(res.status).toBe(403);
    expect(await User.countDocuments({ role: 'ADMIN' })).toBe(1);
  });

  it('D-04 deletes every trace of the user, leaves other users intact, audits without identity', async () => {
    const ctx = buildTestApp();
    const victim = await signUp(ctx, { email: 'd4-victim@example.com' });
    await createClient(ctx.app)
      .init()
      .then((c) =>
        c.post('/api/auth/login', { email: 'd4-victim@example.com', password: STRONG_PASSWORD }),
      ); // 2nd device
    await victim.post('/api/auth/refresh'); // rotated tokens
    await createClient(ctx.app)
      .init()
      .then((c) => c.post('/api/auth/forgot-password', { email: 'd4-victim@example.com' })); // reset token
    // Phase 4 data: profile (with education + public link) and claims.
    const [cpp, git] = await Skill.create([
      { name: 'C++', kind: 'LANGUAGE', category: 'Languages', slug: 'cpp', languageKey: 'cpp17' },
      { name: 'Git', kind: 'CLAIM_ONLY', category: 'Tools' },
    ]);
    await victim.patch('/api/students/me/profile', {
      headline: 'Victim headline',
      education: {
        institution: 'Victim University',
        degree: 'B.E.',
        fieldOfStudy: null,
        graduationYear: 2027,
      },
    });
    const publicToken = (await victim.post('/api/students/me/public-link')).body.data.urlPath.split(
      '#',
    )[1];
    await victim.post('/api/students/me/skills', { skillId: String(cpp._id) });
    await victim.post('/api/students/me/skills', { skillId: String(git._id) });

    const keeper = await signUp(ctx, { email: 'd4-keeper@example.com' });
    await keeper.post('/api/students/me/skills', { skillId: String(cpp._id) });
    // Phase 7 data: a queued submission and one a worker is holding.
    const ids = await User.find({ email: /^d4-/ }, { email: 1 }).lean();
    const idOf = (name) => ids.find((u) => u.email === `d4-${name}@example.com`)._id;
    const queued = await createSubmission({
      studentId: idOf('victim'),
      sourceCode: 'int main() { /* VICTIM_QUEUED_SOURCE */ }',
    });
    const held = await createSubmission({
      studentId: idOf('victim'),
      sourceCode: 'int main() { /* VICTIM_HELD_SOURCE */ }',
    });
    const claim = await claimSubmission(held._id, { workerId: 'w', now: new Date() });
    await createSubmission({
      studentId: idOf('keeper'),
      sourceCode: 'int main() { /* KEEPER_SOURCE */ }',
    });
    // Phase 8 data: an evaluated submission of each, with what a result can hold.
    const evaluate = async (name, mark) => {
      const done = await queuedFor(idOf(name), await storedVersion());
      const { token } = await claimSubmission(done._id, { workerId: 'w', now: new Date() });
      const evaluationId = await settleSubmission(done._id, {
        token,
        now: new Date(),
        evaluation: evaluationData({
          verdict: 'COMPILATION_ERROR',
          compileOutput: `main.cpp:1: error: ${mark}`,
        }),
      });
      return { submissionId: String(done._id), evaluationId };
    };
    const evaluated = await evaluate('victim', 'VICTIM_COMPILE_OUTPUT');
    await evaluate('keeper', 'KEEPER_COMPILE_OUTPUT');
    // Phase 9 data: evidence for each, and a recalculation requested for the victim.
    await createEvidenceRebuild().request({ role: 'SYSTEM' }, { studentId: idOf('victim') });
    await runEvidence();
    expect(await SkillEvidence.countDocuments()).toBe(2);
    const victimEvidence = (await SkillEvidence.find({ studentId: idOf('victim') }).lean()).concat(
      await EvidenceState.find({ studentId: idOf('victim') }).lean(),
    );

    const victimUser = await User.findOne({ email: 'd4-victim@example.com' }).lean();
    const victimId = String(victimUser._id);
    const victimSessionIds = (await Session.find({ userId: victimUser._id }).lean()).map((s) =>
      String(s._id),
    );
    const victimTokenHashes = (
      await RefreshToken.find({ sessionId: { $in: victimSessionIds } }).lean()
    ).map((t) => t.tokenHash);
    expect(victimSessionIds.length).toBe(2);
    expect(victimTokenHashes.length).toBeGreaterThanOrEqual(3);
    const victimProfile = await StudentProfile.findOne({ userId: victimUser._id }).lean();
    const victimClaimIds = (await StudentSkill.find({ studentId: victimUser._id }).lean()).map(
      (c) => String(c._id),
    );
    expect(victimClaimIds).toHaveLength(2);
    // Phase 12 data: an organization saved both students and wrote about them.
    const orgId = new mongoose.Types.ObjectId();
    for (const name of ['victim', 'keeper']) {
      const about = { orgId, studentId: idOf(name), createdAt: new Date() };
      await SavedCandidate.create(about);
      await CandidateNote.create({ ...about, body: `NOTE_ABOUT_${name.toUpperCase()}` });
    }

    // Phase 13 data: a rebuild standing at the victim, and a suspension reason.
    await EvidenceRebuild.create({
      open: true,
      cursor: idOf('victim'),
      requestedAt: new Date(),
    });
    await AuditLog.create({
      action: 'USER_SUSPENDED',
      targetType: 'USER',
      targetId: idOf('victim'),
      subjectId: idOf('victim'),
      details: { reason: 'VICTIM_SUSPENSION_REASON' },
    });

    // Phase 14 data: consent and an analysis for each.
    for (const name of ['victim', 'keeper']) {
      await SkillInsight.create({
        studentId: idOf(name),
        consentVersion: 'v',
        consentedAt: new Date(),
        analysis: { summary: `ANALYSIS_OF_${name.toUpperCase()}` },
        expiresAt: new Date(Date.now() + 60_000),
      });
    }

    const res = await del(victim);
    expect(res.status).toBe(204);
    expect(victim.cookie('pw_at')).toBeUndefined();

    // No leftovers: search EVERY collection for the user's id, email, sessions, tokens.
    const dump = await dumpDatabase();
    for (const needle of [
      victimId,
      'd4-victim@example.com',
      ...victimSessionIds,
      ...victimTokenHashes,
      String(victimProfile._id),
      victimProfile.publicLink.tokenHash,
      'Victim headline',
      'Victim University',
      ...victimClaimIds,
      String(queued._id),
      String(held._id),
      queued.sourceHash,
      queued.requestId,
      claim.token,
      'VICTIM_QUEUED_SOURCE',
      'VICTIM_HELD_SOURCE',
      'VICTIM_COMPILE_OUTPUT',
      'NOTE_ABOUT_VICTIM',
      'VICTIM_SUSPENSION_REASON',
      'ANALYSIS_OF_VICTIM',
      evaluated.submissionId,
      evaluated.evaluationId,
      ...victimEvidence.map((doc) => String(doc._id)),
    ]) {
      expect(dump).not.toContain(needle);
    }
    expect(dump).toContain('NOTE_ABOUT_KEEPER');
    expect(dump).toContain('ANALYSIS_OF_KEEPER');
    expect(await SavedCandidate.countDocuments()).toBe(1);
    expect(dump).toContain('KEEPER_SOURCE');
    expect(dump).toContain('KEEPER_COMPILE_OUTPUT');
    expect(await Submission.countDocuments()).toBe(2);
    expect(await Evaluation.countDocuments()).toBe(1);
    expect(await SkillEvidence.countDocuments()).toBe(1);
    expect(await EvidenceState.countDocuments()).toBe(1);
    // The public link is dead.
    const anon = await createClient(ctx.app).init();
    expect(
      (await anon.get('/api/public/profile', { headers: { 'X-Profile-Token': publicToken } }))
        .status,
    ).toBe(404);
    // Skills themselves are platform data and stay; the keeper's claim is untouched.
    expect(await Skill.countDocuments()).toBe(2);
    expect(await StudentSkill.countDocuments()).toBe(1);

    // Audit entry exists and carries no identity.
    const audit = await AuditLog.findOne({ action: 'ACCOUNT_DELETED' }).lean();
    expect(audit).toMatchObject({ role: 'STUDENT' });
    expect(Object.keys(audit).sort()).toEqual(['__v', '_id', 'action', 'at', 'role']);

    // The other user is untouched.
    expect((await keeper.get('/api/auth/me')).status).toBe(200);
    // The same browser can keep using the site (it got a fresh anonymous CSRF
    // token), but the deleted account can no longer sign in.
    const again = await victim.post('/api/auth/login', {
      email: 'd4-victim@example.com',
      password: STRONG_PASSWORD,
    });
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('D-04b every registered deletion step is covered by the no-leftovers test', () => {
    // When a later phase adds a step, it must also extend D-04's seeded data.
    expect(ACCOUNT_DELETION_STEPS.map((s) => s.name)).toEqual([
      'refreshTokens',
      'sessions',
      'authTokens',
      'skillEvidence', // Phase 9
      'evidenceStates',
      'skillInsights', // Phase 14
      'evidenceRebuildCursor', // Phase 13
      'evaluations',
      'submissions',
      'studentSkills',
      'studentProfiles',
      'candidateShortlisting', // Phase 12
      'shortlistReferences', // Phase 12, member side: organizationDeletion.test.js
      'organizationMembership', // Phase 5 data: organizationDeletion.test.js
      'organizationReferences',
      'auditReferences',
      'user',
    ]);
  });

  it('D-05 if a step fails, nothing is deleted, but sessions are still revoked', async () => {
    const failing = [
      ...ACCOUNT_DELETION_STEPS.slice(0, 2),
      {
        name: 'boom',
        run: async () => {
          throw new Error('simulated failure');
        },
      },
      ...ACCOUNT_DELETION_STEPS.slice(2),
    ];
    const ctx = buildTestApp({ deletionSteps: failing });
    const client = await signUp(ctx, { email: 'd5@example.com' });
    const res = await del(client);
    expect(res.status).toBe(500);

    // Transaction rolled back: user, sessions and tokens still exist…
    expect(await User.countDocuments()).toBe(1);
    expect(await Session.countDocuments()).toBe(1);
    expect(await RefreshToken.countDocuments()).toBeGreaterThan(0);
    expect(await AuditLog.countDocuments()).toBe(0);
    // …but every session was revoked first, so no device stays signed in.
    expect((await Session.findOne().lean()).revokeReason).toBe('ACCOUNT_DELETED');
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });

  it('D-05b a failure AFTER the profile and claim steps rolls all of them back', async () => {
    const steps = [...ACCOUNT_DELETION_STEPS];
    const userStep = steps.findIndex((st) => st.name === 'user');
    steps.splice(userStep, 0, {
      name: 'boom',
      run: async () => {
        throw new Error('simulated failure after studentSkills + studentProfiles');
      },
    });
    const ctx = buildTestApp({ deletionSteps: steps });
    const client = await signUp(ctx, { email: 'd5b@example.com' });
    const [cpp] = await Skill.create([
      { name: 'C++', kind: 'LANGUAGE', category: 'Languages', slug: 'cpp', languageKey: 'cpp17' },
    ]);
    await client.patch('/api/students/me/profile', { headline: 'Still here' });
    await client.post('/api/students/me/skills', { skillId: String(cpp._id) });
    const token = (await client.post('/api/students/me/public-link')).body.data.urlPath.split(
      '#',
    )[1];
    const me = await User.findOne({ email: 'd5b@example.com' }).lean();
    await createSubmission({ studentId: me._id });

    expect((await del(client)).status).toBe(500);

    const user = await User.findOne({ email: 'd5b@example.com' }).lean();
    expect(user).toBeTruthy();
    const profile = await StudentProfile.findOne({ userId: user._id }).lean();
    expect(profile).toMatchObject({ headline: 'Still here', claimedSkillsCount: 1 });
    expect(profile.publicLink).toBeTruthy();
    expect(await StudentSkill.countDocuments({ studentId: user._id })).toBe(1);
    expect(await Submission.countDocuments({ studentId: user._id })).toBe(1);
    // Sessions were still revoked first (committed before the transaction).
    expect((await client.get('/api/auth/me')).status).toBe(401);
    // The account still exists, so its public link still resolves.
    const anon = await createClient(ctx.app).init();
    expect(
      (await anon.get('/api/public/profile', { headers: { 'X-Profile-Token': token } })).status,
    ).toBe(200);
  });

  it('D-07 requires authentication and is rate limited', async () => {
    const ctx = buildTestApp();
    const anon = await createClient(ctx.app).init();
    expect((await del(anon)).status).toBe(401);
    const client = await signUp(ctx, { email: 'd7@example.com' });
    for (let i = 0; i < 5; i += 1)
      await del(client, { password: 'wrong password!!', confirm: 'DELETE' });
    expect((await del(client)).status).toBe(429);
  });
});
