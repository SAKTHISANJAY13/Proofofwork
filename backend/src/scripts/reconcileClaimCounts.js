/** npm run db:reconcile-claims: recompute claimedSkillsCount from claim records. */
import mongoose from 'mongoose';
import { loadEnv } from '../config/env.js';
import { reconcileClaimCounts } from '../modules/students/claimCounts.js';

/* eslint-disable no-console */
const env = loadEnv();
await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
try {
  const { checked, fixed } = await reconcileClaimCounts();
  console.log(`Claim counters: ${checked} profiles checked, ${fixed} corrected.`);
} finally {
  await mongoose.disconnect();
}
