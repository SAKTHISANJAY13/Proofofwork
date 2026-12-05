/** npm run db:reconcile-claims: recompute claimedSkillsCount from claim records. */
import mongoose from 'mongoose';
import { StudentProfile } from '@proofwork/shared/models';
import { loadEnv } from '../config/env.js';
import { connectForScript } from './connectForScript.js';
import { reconcileClaimCounts } from '../modules/students/claimCounts.js';

/* eslint-disable no-console */
const env = loadEnv();
// Its upsert relies on one profile per user.
await connectForScript(env.MONGODB_URI, { requires: [StudentProfile] });
try {
  const { checked, fixed } = await reconcileClaimCounts();
  console.log(`Claim counters: ${checked} profiles checked, ${fixed} corrected.`);
} finally {
  await mongoose.disconnect();
}
