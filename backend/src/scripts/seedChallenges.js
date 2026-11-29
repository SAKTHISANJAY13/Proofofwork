/**
 * Load challenge content folders into the database (P6-2):
 *
 *   npm run seed:challenges -- --dir content/challenges
 *   npm run seed:challenges -- --dir content/challenges --new-version
 *
 * New challenges are created and published. Existing ones are left alone unless
 * --new-version is given, and even then drafts, archived challenges and versions
 * published in the app are never touched. Nothing is ever deleted. The format is
 * described in modules/challenges/contentFiles.js. Run `npm run seed:skills` first.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { Challenge, ChallengeTestCase, ChallengeVersion } from '@proofwork/shared/models';
import { loadEnv } from '../config/env.js';
import { readContentDirectory } from '../modules/challenges/contentFiles.js';
import { createContentLoader } from '../modules/challenges/contentLoader.js';

/* eslint-disable no-console */
const USAGE = 'Usage: npm run seed:challenges -- --dir <folder> [--new-version]';
const fail = (message) => {
  console.error(`Error: ${message}`);
  process.exit(1);
};

let options;
try {
  ({ values: options } = parseArgs({
    options: { dir: { type: 'string' }, 'new-version': { type: 'boolean', default: false } },
  }));
} catch (err) {
  fail(`${err.message}\n${USAGE}`);
}
if (!options.dir) fail(USAGE);

// npm runs this in backend/; a relative folder means relative to where it was typed.
const directory = path.resolve(process.env.INIT_CWD ?? process.cwd(), options.dir);
let sources;
try {
  sources = await readContentDirectory(directory);
} catch (err) {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') fail(`No folder at ${directory}`);
  throw err;
}
if (!sources.length) fail(`No challenge folders in ${directory}`);

const env = loadEnv();
await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
try {
  // The unique address and one-draft indexes are what rule out duplicates.
  for (const model of [Challenge, ChallengeVersion, ChallengeTestCase]) await model.syncIndexes();
  const { invalid, results } = await createContentLoader().load(sources, {
    newVersion: options['new-version'],
  });
  for (const { folder, problems } of invalid) {
    console.error(`${folder}:`);
    for (const problem of problems) console.error(`  - ${problem}`);
  }
  for (const { slug, outcome, detail } of results) {
    console.log(`${outcome.padEnd(9)} ${slug}${detail ? `  (${detail})` : ''}`);
  }
  if (invalid.length) console.error('Nothing was loaded. Fix these problems and run it again.');
  if (invalid.length || results.some((r) => r.outcome === 'failed')) process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
