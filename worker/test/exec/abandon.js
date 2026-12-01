/**
 * Started by lifecycle.exec.test.js and killed there: a worker that dies while a
 * container runs. Reads a compiled program on stdin and runs it for a long time.
 */
import { runRequest } from '../../src/execution/limits.js';
import { createEngine } from '../../src/sandbox/engine.js';
import { createSandbox } from '../../src/sandbox/index.js';
import { socketPath } from './paths.js';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);

const wanted = process.env.SANDBOX_IMAGE || 'proofwork-sandbox:build';
const image = await createEngine({ socketPath }).inspectImage(wanted);
const sandbox = createSandbox({
  socketPath,
  imageId: image.Id,
  clock: { now: () => new Date() },
});
process.stdout.write('starting\n');
await sandbox.run(
  runRequest({
    binary: Buffer.concat(chunks),
    input: Buffer.alloc(0),
    limits: { timeLimitMs: 5000, memoryLimitMb: 64 },
  }),
);
