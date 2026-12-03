/**
 * npm run evidence:rebuild [-- --student <id>]: mark evidence to be recalculated
 * under the active rules. The worker's jobs role does the calculating. Safe to
 * repeat. Run it once after upgrading to evidence, and after releasing new rules.
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { EvidenceState, SkillEvidence } from '@proofwork/shared/models';
import { loadEnv } from '../config/env.js';
import { createEvidenceRebuild } from '../modules/evidence/rebuild.service.js';

/* eslint-disable no-console */
const fail = (message) => {
  console.error(`Error: ${message}`);
  process.exit(1);
};

let options;
try {
  ({ values: options } = parseArgs({ options: { student: { type: 'string' } } }));
} catch (err) {
  fail(`${err.message}\nUsage: npm run evidence:rebuild [-- --student <id>]`);
}
if (options.student !== undefined && !/^[a-f0-9]{24}$/.test(options.student)) {
  fail('--student must be a 24-character id');
}

const env = loadEnv();
await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
try {
  // The unique indexes are what rule out duplicates.
  for (const model of [EvidenceState, SkillEvidence]) await model.createIndexes();
  const result = await createEvidenceRebuild().request(
    { role: 'SYSTEM' },
    { studentId: options.student },
  );
  if (!result) fail('That student has no graded results.');
  console.log(`Marked ${result.marked} student(s). The worker recalculates them.`);
} finally {
  await mongoose.disconnect();
}
