import { Challenge, ChallengeTestCase, ChallengeVersion, Skill } from '@proofwork/shared/models';
import {
  CHALLENGE_LIMITS as LIMITS,
  CHALLENGE_STATUS,
  SKILL_KIND,
  SKILL_STATUS,
  UMBRELLA_SKILL_SLUG,
} from '@proofwork/shared/constants';
import { sha256 } from '@proofwork/shared/crypto';
import { AppError } from '../../lib/AppError.js';
import { checkFits, createChallengeAuthoring } from './authoring.service.js';
import { createChallengeSchema, testCaseSchema } from './challenges.validators.js';
import { createChallengeLifecycle } from './lifecycle.service.js';
import { publishIssues } from './publishChecks.js';

/**
 * Loading challenge content files into the database, through the SAME validators and
 * services as the admin API.
 *
 * It never overwrites work:
 *   - a new address is created and published;
 *   - an address that already exists is left alone, unless `newVersion` is set, the
 *     files differ, AND the published version was itself loaded from files. Drafts,
 *     archived challenges and versions published in the app are never touched.
 * Everything is checked before the first write; a challenge that fails half way is
 * removed again.
 */

/** Marks a version as loaded from files; only such versions may be replaced by files. */
export const LOADED_NOTE = 'Loaded from content files.';

/** Audit entries made by the loader name no person. */
const SYSTEM = Object.freeze({ id: undefined, role: 'SYSTEM' });

const describeIssue = (prefix) => (issue) => {
  const where = [prefix, issue.path.join('.')].filter(Boolean).join(' ');
  return where ? `${where}: ${issue.message}` : issue.message;
};

/** The tests as the services accept them, or problems. */
function checkTests(tests, problems) {
  const parsed = [];
  const refs = [];
  for (const { label, ...test } of tests) {
    const result = testCaseSchema.safeParse({ revision: 1, ...test });
    if (!result.success) {
      problems.push(...result.error.issues.map(describeIssue(label)));
      continue;
    }
    const { revision: _revision, ...value } = result.data;
    const ref = {
      visibility: value.visibility,
      inputHash: sha256(value.input),
      inputBytes: Buffer.byteLength(value.input),
    };
    try {
      checkFits(refs, ref);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      problems.push(`${label}: ${err.details?.[0]?.message ?? err.message}`);
      continue;
    }
    refs.push(ref);
    parsed.push({ ...value, explanation: value.explanation ?? null });
  }
  return { parsed, refs };
}

/** Validate one folder against the API rules and the skill list. */
async function prepare(source, skills) {
  const problems = [...source.problems];
  const { manifest } = source;
  if (!manifest) return { folder: source.folder, problems };

  const topics = manifest.topics.map((slug) => skills.get(slug));
  manifest.topics.forEach((slug, i) => {
    const skill = topics[i];
    if (skill?.kind !== SKILL_KIND.TOPIC) problems.push(`Unknown topic "${slug}".`);
    else if (skill.status !== SKILL_STATUS.ACTIVE) problems.push(`Topic "${slug}" is retired.`);
  });
  const known = topics.filter(Boolean);

  const content = createChallengeSchema.safeParse({
    slug: manifest.slug,
    title: manifest.title,
    difficulty: manifest.difficulty,
    ...source.sections,
    topicIds: known.map((s) => String(s._id)),
    ...(manifest.limits && { limits: manifest.limits }),
    ...(manifest.languages && { languages: manifest.languages }),
    referenceSolution:
      source.solution === undefined ? null : { language: 'cpp17', sourceCode: source.solution },
  });
  if (!content.success) problems.push(...content.error.issues.map(describeIssue()));

  const { parsed: tests, refs } = checkTests(source.tests, problems);
  if (problems.length) return { folder: source.folder, problems };

  // The publish checklist, before anything is written.
  const umbrella = skills.get(UMBRELLA_SKILL_SLUG);
  const tagged = [...known, ...(umbrella ? [umbrella] : [])];
  const limits = {
    timeLimitMs: LIMITS.TIME_MS_DEFAULT,
    memoryLimitMb: LIMITS.MEMORY_MB_DEFAULT,
    ...content.data.limits,
  };
  const complete = { ...content.data, limits, languages: content.data.languages ?? ['cpp17'] };
  const issues = publishIssues(
    { ...complete, skillIds: tagged.map((s) => s._id), tests: refs },
    tagged,
  );
  problems.push(...issues.map((i) => `${i.path}: ${i.message}`));
  if (problems.length) return { folder: source.folder, problems };
  return {
    folder: source.folder,
    problems,
    slug: content.data.slug,
    // Defaults filled in: a new version takes the files' values, never leftovers from
    // the version it copies.
    content: complete,
    skillIds: tagged.map((s) => String(s._id)),
    tests,
  };
}

/** What identifies a test's content, to compare files with what is stored. */
const testKey = (t) =>
  JSON.stringify([t.visibility, t.input, t.expectedOutput, t.explanation ?? null]);

const fingerprint = (v) =>
  JSON.stringify([
    v.title,
    v.difficulty,
    v.statement,
    v.inputFormat,
    v.outputFormat,
    v.constraints,
    v.skillIds,
    [v.limits.timeLimitMs, v.limits.memoryLimitMb],
    v.languages,
    v.referenceSolution?.sourceCode ?? null,
    v.tests,
  ]);

const wanted = ({ content, skillIds, tests }) =>
  fingerprint({ ...content, skillIds, tests: tests.map(testKey) });

/** A version's tests with their data, in order. */
async function storedTests(version) {
  const records = await ChallengeTestCase.find({
    _id: { $in: version.tests.map((t) => t.testCaseId) },
  })
    .select('+input +expectedOutput')
    .lean();
  const byId = new Map(records.map((r) => [String(r._id), r]));
  return version.tests.map((t) => ({
    id: String(t.testCaseId),
    key: testKey(byId.get(String(t.testCaseId))),
  }));
}

export function createContentLoader({ clock } = {}) {
  const authoring = createChallengeAuthoring({ clock });
  const lifecycle = createChallengeLifecycle({ clock });

  async function createNew({ content, tests }) {
    const id = await authoring.create(SYSTEM, content);
    let revision = 1;
    try {
      for (const test of tests) {
        await authoring.addTest(SYSTEM, id, { revision, ...test });
        revision += 1;
      }
      await lifecycle.publish(SYSTEM, id, { revision, changeNote: LOADED_NOTE });
    } catch (err) {
      // Only if nobody else changed it meanwhile: the revision guard sees to that.
      await lifecycle.remove(SYSTEM, id, { revision }).catch(() => {});
      throw err;
    }
  }

  async function publishNewVersion(challenge, { content, tests }) {
    const id = String(challenge._id);
    let { revision } = challenge;
    await lifecycle.startDraft(SYSTEM, id, { revision });
    revision += 1;
    try {
      const { slug: _slug, ...changes } = content;
      await authoring.editDraft(SYSTEM, id, { revision, ...changes });
      revision += 1;

      // Unchanged tests keep their records; the rest are removed, added and ordered.
      const current = await ChallengeVersion.findOne({ challengeId: id, state: 'DRAFT' }).lean();
      const existing = await storedTests(current);
      const keys = tests.map(testKey);
      const reused = new Map();
      for (const test of existing) {
        if (keys.includes(test.key)) reused.set(test.key, test.id);
        else {
          await authoring.removeTest(SYSTEM, id, test.id, { revision });
          revision += 1;
        }
      }
      const order = [];
      for (const [i, test] of tests.entries()) {
        let testId = reused.get(keys[i]);
        if (!testId) {
          testId = await authoring.addTest(SYSTEM, id, { revision, ...test });
          revision += 1;
        }
        order.push(testId);
      }
      await authoring.reorderTests(SYSTEM, id, { revision, testIds: order });
      revision += 1;
      await lifecycle.publish(SYSTEM, id, { revision, changeNote: LOADED_NOTE });
    } catch (err) {
      await lifecycle.discardDraft(SYSTEM, id, { revision }).catch(() => {});
      throw err;
    }
  }

  /** Decide what to do with one prepared challenge, and do it. */
  async function apply(definition, { newVersion }) {
    const done = (outcome, detail) => ({ slug: definition.slug, outcome, detail });
    const challenge = await Challenge.findOne({ slug: definition.slug }).lean();
    if (!challenge) {
      await createNew(definition);
      return done('created');
    }
    if (challenge.status === CHALLENGE_STATUS.DRAFT) {
      return done('skipped', 'An unpublished draft already uses this address.');
    }
    if (challenge.status === CHALLENGE_STATUS.ARCHIVED) {
      return done('skipped', 'The challenge is archived.');
    }
    const current = await ChallengeVersion.findById(challenge.currentVersionId)
      .select('+referenceSolution')
      .lean();
    const stored = fingerprint({
      ...current,
      skillIds: current.skillIds.map(String),
      tests: (await storedTests(current)).map((t) => t.key),
    });
    if (stored === wanted(definition)) return done('unchanged');
    if (!newVersion) {
      return done('skipped', 'The files differ. Use --new-version to publish them.');
    }
    if (current.changeNote !== LOADED_NOTE) {
      return done('skipped', 'The published version was made in the app, not loaded from files.');
    }
    if (challenge.draftVersionId) {
      return done('skipped', 'Someone is drafting a new version in the app.');
    }
    if (current.difficulty !== definition.content.difficulty) {
      return done('failed', "The difficulty can't change once published.");
    }
    await publishNewVersion(challenge, definition);
    return done('updated');
  }

  return {
    /**
     * @param {object[]} sources from readContentDirectory()
     * @returns {Promise<{ invalid: {folder, problems}[], results: object[] }>}
     *   When anything is invalid, nothing at all is written.
     */
    async load(sources, { newVersion = false } = {}) {
      const skills = new Map((await Skill.find().lean()).map((s) => [s.slug, s]));
      const definitions = [];
      for (const source of sources) definitions.push(await prepare(source, skills));

      const folders = new Map();
      for (const d of definitions.filter((x) => x.slug)) {
        if (folders.has(d.slug)) {
          d.problems.push(`The address "${d.slug}" is also used by ${folders.get(d.slug)}.`);
        } else folders.set(d.slug, d.folder);
      }
      const invalid = definitions
        .filter((d) => d.problems.length)
        .map(({ folder, problems }) => ({ folder, problems }));
      if (invalid.length) return { invalid, results: [] };

      const results = [];
      for (const definition of definitions) {
        try {
          results.push(await apply(definition, { newVersion }));
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          results.push({ slug: definition.slug, outcome: 'failed', detail: err.message });
        }
      }
      return { invalid, results };
    },
  };
}
