import { homedir } from 'node:os';
import { join } from 'node:path';

export const VM = 'proofwork-sandbox';
export const socketPath =
  process.env.SANDBOX_DOCKER_SOCKET || join(homedir(), '.lima', VM, 'sock', 'docker.sock');
