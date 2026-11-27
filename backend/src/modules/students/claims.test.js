import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Skill, StudentSkill } from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  createClient,
  disconnectTestDb,
  signUp,
} from '../../test/helpers.js';
import { SKILLS } from '../../scripts/seed/skills.data.js';
import { seedSkills } from '../skills/seedSkills.js';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);
beforeEach(async () => {
  await clearDb();
  await seedSkills(SKILLS);
});

const SKILLS_URL = '/api/students/me/skills';
const idOf = async (slug) => String((await Skill.findOne({ slug }).lean())._id);
const claim = (client, skillId) => client.post(SKILLS_URL, { skillId });

describe('claimed skills', () => {
  it('starts empty; claiming returns 201 with the skill and CLAIMED status', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    expect((await client.get(SKILLS_URL)).body.data).toEqual([]);
    const res = await claim(client, await idOf('cpp'));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      skill: { name: 'C++', slug: 'cpp', kind: 'LANGUAGE', assessable: true, active: true },
      evidenceStatus: 'CLAIMED',
    });
    expect(Object.keys(res.body.data).sort()).toEqual(['claimedAt', 'evidenceStatus', 'skill']);
  });

  it('lists claims by category display order, then name', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    for (const slug of ['git', 'react', 'python', 'cpp', 'dynamic-programming'])
      await claim(client, await idOf(slug));
    const res = await client.get(SKILLS_URL);
    expect(res.body.data.map((c) => c.skill.name)).toEqual([
      'C++',
      'Python',
      'Dynamic Programming',
      'React',
      'Git',
    ]);
    expect(res.body.data.every((c) => c.evidenceStatus === 'CLAIMED')).toBe(true);
  });

  it('rejects a duplicate claim with 409 ALREADY_CLAIMED', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    const id = await idOf('cpp');
    await claim(client, id);
    const res = await claim(client, id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_CLAIMED');
  });

  it('two simultaneous claims of the same skill: exactly one succeeds', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    const id = await idOf('cpp');
    const results = await Promise.all([claim(client, id), claim(client, id), claim(client, id)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await StudentSkill.countDocuments()).toBe(1);
  });

  it('inactive skills cannot be claimed (409 SKILL_INACTIVE)', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    await Skill.updateOne({ slug: 'java' }, { status: 'INACTIVE' });
    const res = await claim(client, await idOf('java'));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SKILL_INACTIVE');
    expect(await StudentSkill.countDocuments()).toBe(0);
  });

  it('a skill retired after being claimed stays listed (active:false), can be removed, but not re-added', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    const java = await idOf('java');
    await claim(client, java);
    await Skill.updateOne({ slug: 'java' }, { status: 'INACTIVE' });
    const listed = (await client.get(SKILLS_URL)).body.data;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      skill: { name: 'Java', active: false },
      evidenceStatus: 'CLAIMED',
    });
    expect((await client.del(`${SKILLS_URL}/${java}`)).status).toBe(204);
    expect((await claim(client, java)).body.error.code).toBe('SKILL_INACTIVE');
  });

  it('unknown skill → 404; malformed ids and extra fields → 400', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    expect((await claim(client, '0123456789abcdef01234567')).status).toBe(404);
    expect((await claim(client, 'not-an-id')).status).toBe(400);
    expect((await client.post(SKILLS_URL, {})).status).toBe(400);
    const withStatus = await client.post(SKILLS_URL, {
      skillId: await idOf('cpp'),
      evidenceStatus: 'DEMONSTRATED',
    });
    expect(withStatus.status).toBe(400); // a claim can never set its own status
    expect(
      (
        await client.post(SKILLS_URL, {
          skillId: await idOf('cpp'),
          studentId: '0123456789abcdef01234567',
        })
      ).status,
    ).toBe(400);
    expect(await StudentSkill.countDocuments()).toBe(0);
  });

  it('caps claims at 30 (409 CLAIM_LIMIT)', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    const extra = await Skill.create(
      Array.from({ length: 11 }, (_, i) => ({
        name: `Extra Skill ${i}`,
        kind: 'CLAIM_ONLY',
        category: 'Tools',
      })),
    );
    const all = [...(await Skill.find({ status: 'ACTIVE' }).lean()), ...extra].slice(0, 31);
    for (const s of all.slice(0, 30)) expect((await claim(client, String(s._id))).status).toBe(201);
    const res = await claim(client, String(all[30]._id));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CLAIM_LIMIT');
  });

  it('removing: 204, then 404 NOT_CLAIMED; malformed id → 400', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    const id = await idOf('cpp');
    await claim(client, id);
    expect((await client.del(`${SKILLS_URL}/${id}`)).status).toBe(204);
    const again = await client.del(`${SKILLS_URL}/${id}`);
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe('NOT_CLAIMED');
    expect((await client.del(`${SKILLS_URL}/xyz`)).status).toBe(400);
  });

  it('each student only touches their own claims', async () => {
    const ctx = buildTestApp();
    const ada = await signUp(ctx, { email: 'ada@example.com' });
    const bob = await signUp(ctx, { email: 'bob@example.com' });
    const cpp = await idOf('cpp');
    await claim(ada, cpp);
    // Bob removing "cpp" can only ever target Bob's own claims.
    expect((await bob.del(`${SKILLS_URL}/${cpp}`)).status).toBe(404);
    expect((await ada.get(SKILLS_URL)).body.data).toHaveLength(1);
    expect((await bob.get(SKILLS_URL)).body.data).toEqual([]);
    expect((await claim(bob, cpp)).status).toBe(201); // the same skill, separately
  });

  it('only students (signed in) can claim', async () => {
    const ctx = buildTestApp();
    const anon = await createClient(ctx.app).init();
    expect((await anon.get(SKILLS_URL)).status).toBe(401);
    const employer = await signUp(ctx, { email: 'emp@example.com', role: 'EMPLOYER' });
    expect((await employer.post(SKILLS_URL, { skillId: await idOf('cpp') })).status).toBe(403);
  });

  it('claiming 3 skills completes the "skills" checklist item', async () => {
    const ctx = buildTestApp();
    const client = await signUp(ctx, { email: 'ada@example.com' });
    for (const slug of ['cpp', 'git']) await claim(client, await idOf(slug));
    const item = async () =>
      (await client.get('/api/students/me/profile')).body.data.completion.items.find(
        (i) => i.key === 'skills',
      ).done;
    expect(await item()).toBe(false);
    await claim(client, await idOf('sql'));
    expect(await item()).toBe(true);
  });
});
