/**
 * Withdraw all access held in a RESTORED database (restore/quarantine.js).
 *
 *   RESTORE_MONGODB_URI=… npm run db:quarantine-restore -- --confirm <database name>
 *
 * It deliberately ignores backend/.env and MONGODB_URI, so it can't be pointed at the
 * live database by habit, and the database name must be typed.
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { quarantineRestoredData } from './restore/quarantine.js';

/* eslint-disable no-console */
const usage = 'Usage: RESTORE_MONGODB_URI=… npm run db:quarantine-restore -- --confirm <database>';
let confirm;
try {
  ({
    values: { confirm },
  } = parseArgs({ options: { confirm: { type: 'string' } } }));
} catch {
  confirm = undefined;
}
const uri = process.env.RESTORE_MONGODB_URI;
if (!uri || !confirm) {
  console.error(usage);
  process.exit(2);
}

try {
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
    autoIndex: false,
    autoCreate: false,
  });
  if (mongoose.connection.name !== confirm) {
    console.error('--confirm does not name the database in the URI. Nothing was changed.');
    process.exitCode = 2;
  } else {
    console.log(JSON.stringify(await quarantineRestoredData({ now: new Date() })));
  }
} catch (err) {
  // Not err.message: it can quote the connection string or stored values.
  console.error(`Quarantine failed (${err.codeName ?? err.name}). Run it again before serving.`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
