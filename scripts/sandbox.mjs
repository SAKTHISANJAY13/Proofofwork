/**
 * The developer's commands for the code-execution sandbox (docs/deployment.md):
 *
 *   npm run sandbox:up      create (first time) and start the sandbox VM
 *   npm run sandbox:build   build the image and copy it into the VM
 *   npm run sandbox:verify  check the VM and prove the sandbox's controls
 *   npm run sandbox:down    stop the VM
 *
 * Programs are started with argument lists, never through a shell. Nothing here runs
 * as part of the application.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const VM = 'proofwork-sandbox';
const TAG = 'proofwork-sandbox:build';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const say = (text) => process.stdout.write(`${text}\n`);

/** Run a program, showing its output. */
function run(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: ROOT, stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${program} ${args[0]} failed (${code})`)),
    );
  });
}

/** Run a program and return what it printed. */
function read(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(output.trim()) : reject(new Error(`${program} failed (${code})`)),
    );
  });
}

/** @returns {Promise<{ status: string, dir: string } | null>} */
async function machine() {
  const lines = await read('limactl', ['list', '--format', '{{.Name}}\t{{.Status}}\t{{.Dir}}']);
  for (const line of lines.split('\n')) {
    const [name, status, dir] = line.split('\t');
    if (name === VM) return { status, dir };
  }
  return null;
}

async function runningSocket() {
  const found = await machine();
  if (found?.status !== 'Running') {
    throw new Error('The sandbox VM isn’t running. Start it with: npm run sandbox:up');
  }
  return join(found.dir, 'sock', 'docker.sock');
}

async function up() {
  const found = await machine();
  if (found?.status === 'Running') return say(`${VM} is already running.`);
  if (found) return run('limactl', ['start', '--tty=false', VM]);
  say(`Creating ${VM}. The first time downloads about 0.5 GB and takes a few minutes.`);
  await run('limactl', [
    'start',
    `--name=${VM}`,
    '--tty=false',
    '--timeout=20m',
    join('worker', 'sandbox', 'vm.yaml'),
  ]);
}

/** Copy the image from the ordinary Docker into the VM, without a registry. */
function copy(socket) {
  return new Promise((resolve, reject) => {
    const save = spawn('docker', ['save', TAG], { stdio: ['ignore', 'pipe', 'inherit'] });
    const load = spawn('docker', ['--host', `unix://${socket}`, 'load'], {
      stdio: [save.stdout, 'inherit', 'inherit'],
    });
    let waiting = 2;
    const ended = (code) => {
      if (code !== 0) reject(new Error(`copying the image failed (${code})`));
      else if ((waiting -= 1) === 0) resolve();
    };
    for (const child of [save, load]) child.on('error', reject).on('exit', ended);
  });
}

async function build() {
  const socket = await runningSocket();
  // The ordinary Docker has network access; the VM deliberately has none.
  await run('docker', ['build', '-t', TAG, join('worker', 'sandbox')]);
  await copy(socket);
  const id = await read('docker', [
    '--host',
    `unix://${socket}`,
    'image',
    'inspect',
    TAG,
    '--format',
    '{{.Id}}',
  ]);
  say('\nPut these two lines in worker/.env:\n');
  say(`SANDBOX_DOCKER_SOCKET=${socket}`);
  say(`SANDBOX_IMAGE=${id}`);
}

async function verify() {
  const socket = await runningSocket();
  await run('npm', ['run', 'test:exec', '-w', 'worker'], {
    env: { ...process.env, SANDBOX_DOCKER_SOCKET: socket },
  });
}

async function down() {
  if (!(await machine())) return say(`${VM} doesn’t exist.`);
  await run('limactl', ['stop', VM]);
}

const commands = { up, build, verify, down };
const command = commands[process.argv[2]];
if (!command) {
  say(`Usage: node scripts/sandbox.mjs ${Object.keys(commands).join('|')}`);
  process.exitCode = 1;
} else {
  command().catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  });
}
