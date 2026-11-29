import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';
import mongoose from 'mongoose';
import {
  AuditLog,
  Challenge,
  ChallengeTestCase,
  ChallengeVersion,
  Skill,
} from '@proofwork/shared/models';
import {
  buildTestApp,
  clearDb,
  connectTestDb,
  disconnectTestDb,
  seedUser,
  testEnv,
} from '../../test/helpers.js';
import {
  act,
  createDraft,
  expectData,
  frozenCopy,
  get,
  makeAdmin,
  newDraft,
  publish,
  setupSkills,
} from '../../test/challenges.js';
import { UNBLOCKED, interleave } from '../../test/interleave.js';
import { readContentDirectory } from './contentFiles.js';
import { LOADED_NOTE, createContentLoader } from './contentLoader.js';

/** Loading challenge content files (npm run seed:challenges). */
const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const DEMO = path.join(REPO, 'backend/src/scripts/seed/challenges-demo');

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let directory;
let skills;
beforeEach(async () => {
  await clearDb();
  skills = await setupSkills();
  directory = await mkdtemp(path.join(tmpdir(), 'pw-content-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

const MARKER = 'zqDATAzq';

/** The files of a small, valid challenge. A value of null leaves the file out. */
const files = (slug = 'loaded', changes = {}) => ({
  'challenge.json': JSON.stringify({
    slug,
    title: `Title of ${slug}`,
    difficulty: 'EASY',
    topics: ['strings'],
  }),
  'statement.md': 'A statement.\n',
  'input.md': 'The input.\n',
  'output.md': 'The output.\n',
  'constraints.md': '- A constraint.\n',
  'solution.cpp': 'int main() {}\n',
  'tests/public/01.in': 'public in\n',
  'tests/public/01.out': 'public out\n',
  'tests/public/01.md': 'Because.\n',
  'tests/hidden/01.in': `${MARKER} one\n`,
  'tests/hidden/01.out': 'one\n',
  'tests/hidden/02.in': `${MARKER} two\n`,
  'tests/hidden/02.out': 'two\n',
  ...changes,
});

async function write(content, folder = 'loaded') {
  await rm(path.join(directory, folder), { recursive: true, force: true });
  for (const [name, text] of Object.entries(content)) {
    if (text === null) continue;
    const file = path.join(directory, folder, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
}

const load = async (options, from = directory) =>
  createContentLoader().load(await readContentDirectory(from), options);
const outcomes = async (options, from) => {
  const { invalid, results } = await load(options, from);
  expect(invalid).toEqual([]);
  return results.map((r) => [r.slug, r.outcome]);
};

const count = async () => ({
  challenges: await Challenge.countDocuments(),
  versions: await ChallengeVersion.countDocuments(),
  tests: await ChallengeTestCase.countDocuments(),
});

/** Every stored challenge document, to show that nothing at all changed. */
async function everything() {
  const names = ['challenges', 'challengeversions', 'challengetestcases', 'auditlogs'];
  const dump = [];
  for (const name of names) {
    dump.push(await mongoose.connection.db.collection(name).find().sort({ _id: 1 }).toArray());
  }
  return JSON.stringify(dump);
}

describe('the committed demo content', () => {
  it('loads, publishes and can be read by a student', async () => {
    expect(await outcomes({}, DEMO)).toEqual([
      ['demo-longest-word', 'created'],
      ['demo-sum-two-numbers', 'created'],
    ]);
    expect(await count()).toEqual({ challenges: 2, versions: 2, tests: 8 });

    const ctx = buildTestApp();
    const student = await seedUser(ctx, { email: 'student@example.com', role: 'STUDENT' });
    const page = (await student.client.get('/api/challenges/demo-sum-two-numbers')).body.data;
    expect(page).toMatchObject({
      title: 'Demo: Sum of Two Numbers',
      examples: [{ input: '2 3\n', output: '5\n', explanation: '2 + 3 = 5.' }],
    });
    expect(page.statement).toContain('**demo**');
    expect(JSON.stringify(page)).not.toContain('1000000000 1000000000');
  });

  it('can be loaded again and again without changing anything', async () => {
    await load({}, DEMO);
    const before = await everything();
    for (const options of [{}, { newVersion: true }]) {
      expect((await outcomes(options, DEMO)).map(([, o]) => o)).toEqual(['unchanged', 'unchanged']);
    }
    expect(await everything()).toBe(before);
  });
});

describe('loading', () => {
  it('stores what the files say, public tests first, audited as the system', async () => {
    await write(
      files('loaded', {
        'challenge.json': JSON.stringify({
          slug: 'loaded',
          title: 'Loaded',
          difficulty: 'HARD',
          topics: ['strings', 'arrays-hashing'],
          limits: { timeLimitMs: 2000 },
        }),
        'tests/hidden/10.in': 'ten\r\n',
        'tests/hidden/10.out': 'ten\r\n',
      }),
    );
    await outcomes();
    const challenge = await Challenge.findOne().lean();
    const version = await ChallengeVersion.findById(challenge.currentVersionId)
      .select('+referenceSolution')
      .lean();
    expect(version).toMatchObject({
      state: 'PUBLISHED',
      difficulty: 'HARD',
      changeNote: LOADED_NOTE,
      limits: { timeLimitMs: 2000, memoryLimitMb: 256 },
      referenceSolution: { language: 'cpp17', sourceCode: 'int main() {}\n' },
    });
    expect(version.skillIds.map(String)).toEqual(
      ['strings', 'arrays-hashing', 'dsa'].map((s) => skills[s].id),
    );
    const records = await Promise.all(
      version.tests.map((t) =>
        ChallengeTestCase.findById(t.testCaseId).select('+input +expectedOutput').lean(),
      ),
    );
    expect(records.map((r) => [r.visibility, r.input])).toEqual([
      ['PUBLIC', 'public in\n'],
      ['HIDDEN', `${MARKER} one\n`],
      ['HIDDEN', `${MARKER} two\n`],
      ['HIDDEN', 'ten\n'],
    ]);
    const audit = await AuditLog.find({ targetType: 'CHALLENGE' }).lean();
    expect(audit.every((e) => e.role === 'SYSTEM' && e.actorId === undefined)).toBe(true);
  });

  it('leaves changed files unpublished without --new-version', async () => {
    await write(files());
    await load();
    const before = await everything();
    await write(files('loaded', { 'statement.md': 'A better statement.\n' }));
    const { results } = await load();
    expect(results).toEqual([
      { slug: 'loaded', outcome: 'skipped', detail: expect.stringContaining('--new-version') },
    ]);
    expect(await everything()).toBe(before);
  });

  it('publishes changes as a new version, keeping version 1 and unchanged tests', async () => {
    await write(files('loaded'));
    await load();
    const id = String((await Challenge.findOne().lean())._id);
    const original = await frozenCopy(id, 1);
    const idsOf = async (number) =>
      (await ChallengeVersion.findOne({ number }).lean()).tests.map((t) => String(t.testCaseId));
    const [publicId, , secondHidden] = await idsOf(1);

    await write(
      files('loaded', {
        'statement.md': 'A better statement.\n',
        'tests/hidden/01.out': 'corrected\n', // same input, another answer
        'tests/hidden/00.in': 'zero\n', // new, and ordered before the others
        'tests/hidden/00.out': 'zero\n',
      }),
    );
    expect(await outcomes({ newVersion: true })).toEqual([['loaded', 'updated']]);

    const v2 = await idsOf(2);
    expect(v2).toHaveLength(4);
    expect([v2[0], v2[3]]).toEqual([publicId, secondHidden]);
    expect(await ChallengeTestCase.countDocuments()).toBe(5); // 3 from v1, 2 new
    expect(await frozenCopy(id, 1)).toBe(original);
    expect(await Challenge.findOne().lean()).toMatchObject({
      status: 'PUBLISHED',
      draftVersionId: null,
      latestVersionNumber: 2,
    });

    const after = await everything();
    expect(await outcomes({ newVersion: true })).toEqual([['loaded', 'unchanged']]);
    expect(await everything()).toBe(after);
  });

  it('takes defaults for what the files no longer say, and settles', async () => {
    const withLimits = JSON.stringify({
      slug: 'loaded',
      title: 'Title of loaded',
      difficulty: 'EASY',
      topics: ['strings'],
      limits: { timeLimitMs: 3000, memoryLimitMb: 64 },
    });
    await write(files('loaded', { 'challenge.json': withLimits }));
    await load();
    await write(files('loaded', { 'solution.cpp': null, 'tests/public/01.md': null }));
    expect(await outcomes({ newVersion: true })).toEqual([['loaded', 'updated']]);
    const v2 = await ChallengeVersion.findOne({ number: 2 }).select('+referenceSolution').lean();
    expect(v2.limits).toEqual({ timeLimitMs: 1000, memoryLimitMb: 256 });
    expect(v2.referenceSolution).toBeNull();
    expect(await outcomes({ newVersion: true })).toEqual([['loaded', 'unchanged']]);
  });

  it('adds new folders beside existing challenges', async () => {
    await write(files('first'), 'first');
    await load();
    await write(files('second'), 'second');
    expect(await outcomes()).toEqual([
      ['first', 'unchanged'],
      ['second', 'created'],
    ]);
  });
});

describe('never overwriting work done in the app', () => {
  let admin;
  beforeEach(async () => {
    admin = await makeAdmin(buildTestApp());
  });
  const mine = async () => get(admin, { id: String((await Challenge.findOne().lean())._id) });
  const changed = () => write(files('loaded', { 'statement.md': 'From the files.\n' }));

  async function expectUntouched(reason) {
    const before = await everything();
    const { results } = await load({ newVersion: true });
    expect(results).toEqual([
      { slug: 'loaded', outcome: 'skipped', detail: expect.stringContaining(reason) },
    ]);
    expect(await everything()).toBe(before);
  }

  it('an unpublished draft with the same address', async () => {
    await createDraft(admin, { slug: 'loaded', title: 'Written by hand' });
    await write(files());
    await expectUntouched('unpublished draft');
  });

  it('a draft of a new version', async () => {
    await write(files());
    await load();
    await newDraft(admin, await mine());
    await changed();
    await expectUntouched('drafting a new version');
  });

  it('a version published in the app', async () => {
    await write(files());
    await load();
    await publish(admin, await newDraft(admin, await mine()), { changeNote: 'Fixed in the app' });
    await changed();
    await expectUntouched('made in the app');
  });

  it('an archived challenge', async () => {
    await write(files());
    await load();
    await expectData(act(admin, await mine(), 'archive'));
    await changed();
    await expectUntouched('archived');
  });

  it('a difficulty, which is fixed once published', async () => {
    await write(files());
    await load();
    const before = await everything();
    await write(
      files('loaded', {
        'challenge.json': JSON.stringify({
          slug: 'loaded',
          title: 'Title of loaded',
          difficulty: 'HARD',
          topics: ['strings'],
        }),
      }),
    );
    const { results } = await load({ newVersion: true });
    expect(results[0]).toMatchObject({ outcome: 'failed' });
    expect(await everything()).toBe(before);
  });
});

describe('invalid content', () => {
  const manifest = (over) =>
    JSON.stringify({
      slug: 'loaded',
      title: 'Loaded',
      difficulty: 'EASY',
      topics: ['strings'],
      ...over,
    });

  it.each([
    ['a missing section', { 'output.md': null }, 'Missing output.md'],
    ['a misspelt file', { 'constraint.md': 'x' }, 'Unexpected constraint.md'],
    ['an empty section', { 'statement.md': '  \n' }, 'statement'],
    ['no manifest', { 'challenge.json': null }, 'Missing challenge.json'],
    ['broken JSON', { 'challenge.json': '{' }, 'not valid JSON'],
    ['an unknown setting', { 'challenge.json': manifest({ status: 'PUBLISHED' }) }, 'status'],
    ['a bad address', { 'challenge.json': manifest({ slug: 'No Spaces' }) }, 'slug'],
    ['an unknown topic', { 'challenge.json': manifest({ topics: ['react'] }) }, 'Unknown topic'],
    ['no topic', { 'challenge.json': manifest({ topics: [] }) }, 'topic'],
    ['a bad limit', { 'challenge.json': manifest({ limits: { timeLimitMs: 1 } }) }, 'timeLimitMs'],
    ['an output without input', { 'tests/hidden/02.in': null }, 'needs both'],
    ['an explanation of a hidden test', { 'tests/hidden/01.md': 'why' }, 'Unexpected'],
    ['a stray test file', { 'tests/hidden/03.txt': 'x' }, 'Unexpected'],
    ['a stray test folder', { 'tests/secret/01.in': 'x' }, 'Unexpected tests/secret'],
    [
      'no hidden test',
      {
        'tests/hidden/01.in': null,
        'tests/hidden/01.out': null,
        'tests/hidden/02.in': null,
        'tests/hidden/02.out': null,
      },
      'hidden',
    ],
    ['a repeated input', { 'tests/hidden/02.in': `${MARKER} one\n` }, 'already has this input'],
    ['a control character', { 'tests/hidden/01.out': `${MARKER}\u0000` }, 'control characters'],
    ['a large public test', { 'tests/public/01.in': MARKER.repeat(3000) }, '16 KB'],
    ['text that is not UTF-8', { 'statement.md': Buffer.from([0xff, 0xfe, 0x00]) }, 'UTF-8'],
  ])('%s: nothing at all is written, and no data is printed', async (_label, change, expected) => {
    await write(files('good'), 'good'); // a valid sibling is held back too
    await write(files('loaded', change));
    const { invalid, results } = await load();
    expect(results).toEqual([]);
    expect(invalid.map((i) => i.folder)).toEqual(['loaded']);
    expect(invalid[0].problems.join('\n')).toContain(expected);
    expect(JSON.stringify(invalid)).not.toContain(MARKER);
    expect(await count()).toEqual({ challenges: 0, versions: 0, tests: 0 });
  });

  it('two folders with one address', async () => {
    await write(files('same'), 'a');
    await write(files('same'), 'b');
    const { invalid } = await load();
    expect(invalid).toEqual([
      { folder: 'b', problems: [expect.stringContaining('also used by a')] },
    ]);
    expect(await count()).toEqual({ challenges: 0, versions: 0, tests: 0 });
  });

  it('a retired topic, or a skill list that was never loaded', async () => {
    await write(files());
    await Skill.updateOne({ slug: 'strings' }, { status: 'INACTIVE' });
    expect((await load()).invalid[0].problems.join()).toContain('retired');
    await Skill.deleteMany();
    expect((await load()).invalid[0].problems.join()).toContain('Unknown topic');
  });
});

describe('failures and concurrency', () => {
  const retire = () => Skill.updateOne({ slug: 'strings' }, { status: 'INACTIVE' });

  /** The topic is retired after validation, so publishing is refused half way. */
  const loadWhileRetiring = (options) =>
    interleave(AuditLog, 'create', () => load(options), retire, UNBLOCKED);

  it('removes a new challenge that could not be published', async () => {
    await write(files());
    const { first } = await loadWhileRetiring();
    expect(first.results).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    expect(await count()).toEqual({ challenges: 0, versions: 0, tests: 0 });
  });

  it('discards a new version that could not be published', async () => {
    await write(files());
    await load();
    const id = String((await Challenge.findOne().lean())._id);
    const original = await frozenCopy(id, 1);
    await write(files('loaded', { 'tests/hidden/03.in': 'three', 'tests/hidden/03.out': '3' }));
    const { first } = await loadWhileRetiring({ newVersion: true });
    expect(first.results).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    expect(await count()).toEqual({ challenges: 1, versions: 1, tests: 3 });
    expect(await frozenCopy(id, 1)).toBe(original);
    expect((await Challenge.findOne().lean()).draftVersionId).toBeNull();
  });

  it('two loads at once create each challenge only once', async () => {
    await write(files('first'), 'first');
    await write(files('second'), 'second');
    const runs = await Promise.all([load(), load()]);
    expect(await count()).toEqual({ challenges: 2, versions: 2, tests: 6 });
    const created = runs.flatMap((r) => r.results).filter((r) => r.outcome === 'created');
    expect(created.map((r) => r.slug).sort()).toEqual(['first', 'second']);
    expect((await outcomes()).map(([, o]) => o)).toEqual(['unchanged', 'unchanged']);
  });
});

describe('recovering from an interrupted load (deployment §7)', () => {
  let admin;
  beforeEach(async () => {
    admin = await makeAdmin(buildTestApp());
  });
  const mine = async () => get(admin, { id: String((await Challenge.findOne().lean())._id) });

  /** The connection drops at the loader's next test write, so its clean-up fails too. */
  function interrupt() {
    const update = Challenge.findOneAndUpdate.bind(Challenge);
    let down = false;
    const lost = () => new Error('connection lost');
    vi.spyOn(ChallengeTestCase, 'create').mockImplementation(() => {
      down = true;
      return Promise.reject(lost());
    });
    vi.spyOn(Challenge, 'findOneAndUpdate').mockImplementation((...args) => {
      if (down) throw lost();
      return update(...args);
    });
  }

  it('a half-created challenge: delete it in the app, then load again', async () => {
    await write(files());
    interrupt();
    await expect(load()).rejects.toThrow('connection lost');
    vi.restoreAllMocks();
    expect((await Challenge.findOne().lean()).status).toBe('DRAFT');

    // Later runs leave it alone and say so.
    const { results } = await load();
    expect(results[0]).toMatchObject({
      outcome: 'skipped',
      detail: expect.stringContaining('unpublished draft'),
    });

    const left = await mine();
    const removal = await admin.client.del(`/api/admin/challenges/${left.id}`, {
      revision: left.revision,
    });
    expect(removal.status).toBe(204);
    expect(await outcomes()).toEqual([['loaded', 'created']]);
    expect(await count()).toEqual({ challenges: 1, versions: 1, tests: 3 });
  });

  it('a half-written new version: discard the draft in the app, then load again', async () => {
    await write(files());
    await load();
    const id = String((await Challenge.findOne().lean())._id);
    const original = await frozenCopy(id, 1);
    await write(files('loaded', { 'tests/hidden/03.in': 'three', 'tests/hidden/03.out': '3' }));
    interrupt();
    await expect(load({ newVersion: true })).rejects.toThrow('connection lost');
    vi.restoreAllMocks();
    // The published version is as it was, and still what students get.
    expect(await frozenCopy(id, 1)).toBe(original);
    expect(await Challenge.findOne().lean()).toMatchObject({
      status: 'PUBLISHED',
      draftVersionId: expect.anything(),
    });

    const { results } = await load({ newVersion: true });
    expect(results[0]).toMatchObject({
      outcome: 'skipped',
      detail: expect.stringContaining('drafting a new version'),
    });

    await expectData(
      admin.client.del(`/api/admin/challenges/${id}/draft`, { revision: (await mine()).revision }),
    );
    expect(await outcomes({ newVersion: true })).toEqual([['loaded', 'updated']]);
    expect(await count()).toEqual({ challenges: 1, versions: 2, tests: 4 });
    expect(await frozenCopy(id, 1)).toBe(original);
  });
});

describe('the command', () => {
  const run = (args) => {
    const uri = new URL(inject('mongoUri'));
    uri.pathname = `/${mongoose.connection.name}`;
    const env = { ...process.env, INIT_CWD: directory };
    for (const [key, value] of Object.entries(testEnv({ MONGODB_URI: uri.href }))) {
      env[key] = String(value);
    }
    return promisify(execFile)(process.execPath, ['src/scripts/seedChallenges.js', ...args], {
      cwd: path.join(REPO, 'backend'),
      env,
    });
  };

  it('loads a folder given relative to where it was run, and reports', async () => {
    await write(files(), 'content/loaded');
    const first = await run(['--dir', 'content']);
    expect(first.stdout).toContain('created   loaded');
    const second = await run(['--dir', 'content']);
    expect(second.stdout).toContain('unchanged loaded');
    expect(first.stdout + second.stdout).not.toContain(MARKER);
  });

  it('exits with an error for invalid content or a missing folder', async () => {
    await write(files('loaded', { 'input.md': null }), 'content/loaded');
    await expect(run(['--dir', 'content'])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('Nothing was loaded'),
    });
    await expect(run(['--dir', 'nowhere'])).rejects.toMatchObject({ code: 1 });
    await expect(run([])).rejects.toMatchObject({ stderr: expect.stringContaining('Usage') });
    await expect(run(['--force'])).rejects.toMatchObject({ code: 1 });
    expect(await count()).toEqual({ challenges: 0, versions: 0, tests: 0 });
  });
});

describe('Git', () => {
  const ignored = (file) => {
    try {
      execFileSync('git', ['check-ignore', '--quiet', '--no-index', file], { cwd: REPO });
      return true;
    } catch (err) {
      if (err.status === 1) return false;
      throw err;
    }
  };

  it('ignores the private content folder, and only that', () => {
    expect(ignored('content/challenges/any/tests/hidden/01.in')).toBe(true);
    expect(ignored('content/challenges/any/solution.cpp')).toBe(true);
    expect(ignored('backend/src/scripts/seed/challenges-demo/demo-longest-word/solution.cpp')).toBe(
      false,
    );
    expect(ignored('frontend/src/features/challenges/content/Page.jsx')).toBe(false);
    expect(execFileSync('git', ['ls-files', 'content'], { cwd: REPO }).toString()).toBe('');
  });
});
