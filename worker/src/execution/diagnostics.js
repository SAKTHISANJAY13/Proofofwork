/**
 * The compiler's messages, made fit to show to whoever wrote the code.
 *
 * Source can make the compiler quote other files of its container (for example
 * `#include "/etc/passwd"`, or `#line` naming one). So only what the compiler says
 * about `main.cpp`, the submitted file, is kept, and paths inside the container are
 * taken out. The container holds nothing secret; this keeps it that way by default.
 */
import { EVALUATION_LIMITS } from '@proofwork/shared/constants';
import { COMPILE_REASONS } from './classify.js';

const REASON_TEXT = Object.freeze({
  [COMPILE_REASONS.MEMORY]: 'The compiler ran out of memory.',
  [COMPILE_REASONS.TIME]: 'Compiling took too long.',
  [COMPILE_REASONS.TOO_LARGE]: 'The compiled program is too large.',
  [COMPILE_REASONS.DEVICE]: 'The code includes a device, which the compiler can’t finish reading.',
});

const NOTHING_TO_SHOW = 'The compiler reported an error outside your file.';
const TRUNCATED = '… (more messages left out)';

/** The start of a message about the submitted file. */
const OURS = /^main\.cpp(:|$)/;
/** Lines under a message: the quoted source line, its markers, suggested fixes. */
const EXCERPT = /^\s*(\d*\s*\||\+\+\+ \||\.{6}$)/;
/** Closing lines that name no file. */
const CLOSING = /^(compilation terminated|collect2: error: ld returned \d+ exit status)/;
const CONTAINER_PATH =
  /(?<![\w./])\/(?:bin|dev|etc|home|lib|proc|run|sys|tmp|usr|var|work)\b[^\s:'"`)]*/g;

/** Everything but tabs and ordinary characters, including terminal escapes. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

function aboutOurFile(text) {
  const kept = [];
  let keeping = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(CONTROL, '');
    // Indented lines, and the dots that separate quoted lines.
    if (/^(\s|\.{6}$)/.test(line)) {
      // Belongs to the message above: shown only under one about our file.
      if (keeping && EXCERPT.test(line)) kept.push(line);
      continue;
    }
    keeping = OURS.test(line);
    if (keeping || CLOSING.test(line)) kept.push(line.replace(CONTAINER_PATH, '<system file>'));
  }
  return kept;
}

/** Whole lines only, within the byte limit. */
function fit(lines, maxBytes) {
  const out = [];
  let bytes = 0;
  const room = maxBytes - Buffer.byteLength(`${TRUNCATED}\n`);
  for (const [index, line] of lines.entries()) {
    const size = Buffer.byteLength(`${line}\n`);
    const last = index === lines.length - 1;
    if (bytes + size > (last ? maxBytes : room)) {
      out.push(TRUNCATED);
      break;
    }
    out.push(line);
    bytes += size;
  }
  return out.join('\n');
}

/**
 * @param {Buffer} messages the compiler's raw output
 * @param {string} reason one of COMPILE_REASONS
 * @returns {string} never empty, at most COMPILE_OUTPUT_BYTES_MAX bytes of UTF-8
 */
export function compileDiagnostics(messages, reason) {
  const lines = aboutOurFile(messages.toString('utf8'));
  while (lines.at(-1) === '') lines.pop();
  if (REASON_TEXT[reason]) lines.unshift(REASON_TEXT[reason]);
  if (lines.length === 0) return NOTHING_TO_SHOW;
  return fit(lines, EVALUATION_LIMITS.COMPILE_OUTPUT_BYTES_MAX) || TRUNCATED;
}
