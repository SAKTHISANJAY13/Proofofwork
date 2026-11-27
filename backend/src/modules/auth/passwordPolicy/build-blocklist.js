/**
 * Regenerates common-passwords.txt from a PINNED SecLists commit, so the output is
 * reproducible: the same commit always produces the same file.
 *
 *   node src/modules/auth/passwordPolicy/build-blocklist.js
 *
 * Network access happens only here, when a developer regenerates the list. Password
 * validation at runtime reads the committed file and never calls the network.
 */
import { writeFile } from 'node:fs/promises';

export const SOURCE = Object.freeze({
  repo: 'danielmiessler/SecLists',
  commit: '01bd31a91d11025e37c776b01edfe61c58dba784',
  path: 'Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt',
  license: 'MIT',
});
const MIN_LENGTH = 12; // R4 minimum: shorter entries are already rejected by length
const MAX_LENGTH = 128;
const COUNT = 1000;

async function main() {
  const url = `https://raw.githubusercontent.com/${SOURCE.repo}/${SOURCE.commit}/${SOURCE.path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  const lines = (await res.text()).split(/\r?\n/);

  const seen = new Set();
  const out = [];
  for (const raw of lines) {
    const pw = raw.normalize('NFKC').trim().toLowerCase();
    const len = [...pw].length;
    if (len < MIN_LENGTH || len > MAX_LENGTH || seen.has(pw)) continue;
    seen.add(pw);
    out.push(pw);
    if (out.length === COUNT) break;
  }
  if (out.length !== COUNT) throw new Error(`Only found ${out.length} qualifying entries`);

  await writeFile(new URL('./common-passwords.txt', import.meta.url), out.join('\n') + '\n');
  console.log(`Wrote ${out.length} entries from ${SOURCE.repo}@${SOURCE.commit}`); // eslint-disable-line no-console
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
