/**
 * The E2E stack runs on its own ports, database and Redis database, so it never
 * touches development data:
 *   frontend :5174 → API :4100 → MongoDB "proofwork_e2e", Redis db 1
 */
/**
 * `npm run test:e2e:exec` also configures the code-execution sandbox and runs the
 * evaluation journeys; it needs the sandbox VM and image.
 */
export const WITH_SANDBOX = process.env.E2E_SANDBOX === '1';

export const E2E = Object.freeze({
  frontendUrl: 'http://localhost:5174',
  apiPort: 4100,
  mongoUri: 'mongodb://localhost:27017/proofwork_e2e?replicaSet=rs0',
  redisUrl: 'redis://:proofwork-local-dev@localhost:6379/1',
  workerLog: new URL('./.output/worker.log', import.meta.url),
});
