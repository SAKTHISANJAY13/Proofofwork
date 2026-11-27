/**
 * Load the skill taxonomy into MongoDB.   npm run seed:skills
 * Safe to run any number of times; never deletes anything.
 */
import mongoose from 'mongoose';
import { Skill } from '@proofwork/shared/models';
import { loadEnv } from '../config/env.js';
import { seedSkills } from '../modules/skills/seedSkills.js';
import { SKILLS } from './seed/skills.data.js';

/* eslint-disable no-console */
const env = loadEnv();
await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
try {
  await Skill.syncIndexes();
  const r = await seedSkills(SKILLS);
  console.log(
    `Skills: ${r.created.length} created, ${r.updated.length} updated, ${r.unchanged.length} unchanged.`,
  );
  if (r.notInFile.length) {
    console.warn(
      `In the database but not in the seed file (left untouched): ${r.notInFile.join(', ')}`,
    );
  }
} finally {
  await mongoose.disconnect();
}
