import { expect } from 'vitest';
import mongoose from 'mongoose';
import { Skill } from '@proofwork/shared/models';
import { SKILLS } from '../scripts/seed/skills.data.js';
import { seedSkills } from '../modules/skills/seedSkills.js';
import { seedUser } from './helpers.js';

/** Fixtures shared by the challenge tests. */
export const ADMIN = '/api/admin/challenges';
export const url = (challenge, rest = '') => `${ADMIN}/${challenge.id}${rest}`;

/** The real taxonomy. Returns the skills by slug, with string ids. */
export async function setupSkills() {
  await seedSkills(SKILLS);
  const skills = await Skill.find().lean();
  return Object.fromEntries(skills.map((s) => [s.slug, { ...s, id: String(s._id) }]));
}

let admins = 0;
export const makeAdmin = (ctx) =>
  seedUser(ctx, { email: `admin${(admins += 1)}@proofwork.example`, role: 'ADMIN' });

/** Expect a status and return the body's data. */
export async function expectData(request, status = 200) {
  const res = await request;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
}

export const COMPLETE = {
  title: 'Sum Two Numbers',
  difficulty: 'EASY',
  statement: 'Read two integers and print their **sum**.',
  inputFormat: 'Two integers on one line.',
  outputFormat: 'One integer.',
  constraints: '- Each integer is between 0 and 100.',
};

export const createDraft = (admin, input = {}) =>
  expectData(
    admin.client.post(ADMIN, { title: 'Sum Two Numbers', difficulty: 'EASY', ...input }),
    201,
  );

export const addTest = (admin, challenge, test) =>
  expectData(
    admin.client.post(url(challenge, '/draft/tests'), {
      revision: challenge.revision,
      visibility: 'HIDDEN',
      input: '1 2\n',
      expectedOutput: '3\n',
      ...test,
    }),
    201,
  );

/** A draft with everything publishing needs: all sections, a topic, both kinds of test. */
export async function publishableDraft(admin, skills, input = {}) {
  let challenge = await createDraft(admin, {
    ...COMPLETE,
    topicIds: [skills['arrays-hashing'].id],
    ...input,
  });
  challenge = await addTest(admin, challenge, {
    visibility: 'PUBLIC',
    input: '1 2\n',
    expectedOutput: '3\n',
    explanation: 'One plus two.',
  });
  return addTest(admin, challenge, { input: '40 2\n', expectedOutput: '42\n' });
}

export const act = (admin, challenge, action, body = {}) =>
  admin.client.post(url(challenge, `/${action}`), { revision: challenge.revision, ...body });

export const publish = (admin, challenge, body) =>
  expectData(act(admin, challenge, 'publish', body));

export async function published(admin, skills, input) {
  return publish(admin, await publishableDraft(admin, skills, input));
}

export const newDraft = (admin, challenge) => expectData(act(admin, challenge, 'draft'));

export const editDraft = (admin, challenge, changes) =>
  expectData(
    admin.client.patch(url(challenge, '/draft'), { revision: challenge.revision, ...changes }),
  );

export const get = (admin, challenge) => expectData(admin.client.get(url(challenge)));

/** The stored bytes of a version and everything it refers to, straight from MongoDB. */
export async function frozenCopy(challengeId, number) {
  const db = mongoose.connection.db;
  const version = await db
    .collection('challengeversions')
    .findOne({ challengeId: new mongoose.Types.ObjectId(challengeId), number });
  const ids = version.tests.map((t) => t.testCaseId);
  const tests = await db
    .collection('challengetestcases')
    .find({ _id: { $in: ids } })
    .sort({ _id: 1 })
    .toArray();
  return JSON.stringify({ version, tests });
}
