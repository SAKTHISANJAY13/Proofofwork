import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { TEST_VISIBILITY } from '@proofwork/shared/constants';

/**
 * Reading challenge content from files (P6-2). One folder per challenge:
 *
 *   <folder>/challenge.json   {slug, title, difficulty, topics: [skill slugs],
 *                              limits?: {timeLimitMs?, memoryLimitMb?}, languages?}
 *            statement.md  input.md  output.md  constraints.md
 *            solution.cpp     optional reference solution
 *            tests/public/NAME.in + NAME.out [+ NAME.md, the explanation]
 *            tests/hidden/NAME.in + NAME.out
 *
 * Anything unexpected is an error, so a misspelt file can't be silently left out.
 * Problems name files, never their contents.
 */

const SECTIONS = {
  'statement.md': 'statement',
  'input.md': 'inputFormat',
  'output.md': 'outputFormat',
  'constraints.md': 'constraints',
};
const MANIFEST = 'challenge.json';
const SOLUTION = 'solution.cpp';
const TESTS = 'tests';
/** Larger than any allowed field, even with Windows line endings. */
const FILE_BYTES_MAX = 4 * 1024 * 1024;

const manifestSchema = z
  .object({
    slug: z.string(),
    title: z.string(),
    difficulty: z.string(),
    topics: z.array(z.string()),
    limits: z.record(z.string(), z.unknown()).optional(),
    languages: z.array(z.string()).optional(),
  })
  .strict();

const decoder = new TextDecoder('utf-8', { fatal: true });
const byName = (a, b) => a.localeCompare(b, 'en', { numeric: true });

/** Directory entries, without hidden files such as .DS_Store. */
async function entries(directory) {
  const list = await readdir(directory, { withFileTypes: true });
  return list.filter((e) => !e.name.startsWith('.')).sort((a, b) => byName(a.name, b.name));
}

async function readText(file, label, problems) {
  if ((await stat(file)).size > FILE_BYTES_MAX) {
    problems.push(`${label} is larger than 4 MB.`);
    return '';
  }
  try {
    return decoder.decode(await readFile(file));
  } catch (err) {
    if (err.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw err;
    problems.push(`${label} is not valid UTF-8.`);
    return '';
  }
}

/** The tests of one visibility, in file-name order. */
async function readTests(folder, visibility, problems) {
  const kind = visibility.toLowerCase();
  const directory = path.join(folder, TESTS, kind);
  const files = new Map(); // name → {in, out, md}
  for (const entry of await entries(directory)) {
    const label = `${TESTS}/${kind}/${entry.name}`;
    const extension = path.extname(entry.name).slice(1);
    const allowed = visibility === TEST_VISIBILITY.PUBLIC ? ['in', 'out', 'md'] : ['in', 'out'];
    if (!entry.isFile() || !allowed.includes(extension)) {
      problems.push(`Unexpected ${label}.`);
      continue;
    }
    const name = entry.name.slice(0, -(extension.length + 1));
    if (!files.has(name)) files.set(name, {});
    files.get(name)[extension] = await readText(path.join(directory, entry.name), label, problems);
  }
  const tests = [];
  for (const [name, content] of files) {
    const label = `${TESTS}/${kind}/${name}`;
    if (content.in === undefined || content.out === undefined) {
      problems.push(`${label} needs both a .in and a .out file.`);
      continue;
    }
    tests.push({
      label,
      visibility,
      input: content.in,
      expectedOutput: content.out,
      ...(content.md !== undefined && { explanation: content.md }),
    });
  }
  return tests;
}

/** One challenge folder → {folder, manifest, sections, solution, tests, problems}. */
async function readChallengeFolder(folder) {
  const problems = [];
  const result = { folder: path.basename(folder), sections: {}, tests: [], problems };
  const found = new Map((await entries(folder)).map((e) => [e.name, e]));

  for (const name of found.keys()) {
    if (name !== MANIFEST && name !== SOLUTION && name !== TESTS && !SECTIONS[name]) {
      problems.push(`Unexpected ${name}.`);
    }
  }
  for (const name of [MANIFEST, ...Object.keys(SECTIONS)]) {
    if (!found.get(name)?.isFile()) problems.push(`Missing ${name}.`);
  }

  const read = (name) =>
    found.get(name)?.isFile() ? readText(path.join(folder, name), name, problems) : undefined;

  const manifestText = await read(MANIFEST);
  if (manifestText !== undefined) {
    try {
      const parsed = manifestSchema.safeParse(JSON.parse(manifestText));
      if (parsed.success) result.manifest = parsed.data;
      else {
        for (const issue of parsed.error.issues) {
          problems.push(`${MANIFEST} ${issue.path.join('.')}: ${issue.message}`);
        }
      }
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      problems.push(`${MANIFEST} is not valid JSON.`);
    }
  }
  for (const [file, field] of Object.entries(SECTIONS)) {
    result.sections[field] = (await read(file)) ?? '';
  }
  result.solution = await read(SOLUTION);

  if (!found.get(TESTS)?.isDirectory()) problems.push(`Missing the ${TESTS} folder.`);
  else {
    const kinds = new Map((await entries(path.join(folder, TESTS))).map((e) => [e.name, e]));
    for (const [name, entry] of kinds) {
      if (!entry.isDirectory() || !['public', 'hidden'].includes(name)) {
        problems.push(`Unexpected ${TESTS}/${name}.`);
      }
    }
    // Public first: that is the order they will run in (execution-security).
    for (const visibility of [TEST_VISIBILITY.PUBLIC, TEST_VISIBILITY.HIDDEN]) {
      if (kinds.get(visibility.toLowerCase())?.isDirectory()) {
        result.tests.push(...(await readTests(folder, visibility, problems)));
      }
    }
  }
  return result;
}

/** Every challenge folder directly inside `directory`. Loose files there are ignored. */
export async function readContentDirectory(directory) {
  const folders = (await entries(directory)).filter((e) => e.isDirectory());
  const challenges = [];
  for (const { name } of folders) {
    challenges.push(await readChallengeFolder(path.join(directory, name)));
  }
  return challenges;
}
