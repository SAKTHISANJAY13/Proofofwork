/**
 * What may be logged about an error: what kind it was and where it happened, not
 * what it said (unless made by `loggableError`). Messages and extra properties quote data: a duplicate key names the
 * stored value, a cast or validation error repeats the input, a connection error can
 * carry an address.
 */
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]{0,80}$/;
const FRAME = /^\s+at .*(?::\d+:\d+\)?|\(<anonymous>\)|\(native\)|\[native code\])$/;
const FRAMES_MAX = 30;
const WRITTEN_HERE = Symbol('log-safe message');

/**
 * An error whose message may be logged. Only for a message made of text written in
 * the code and bare names or codes: never a value from a request, a record or a
 * caught error's message.
 */
export function loggableError(message) {
  return Object.assign(new Error(message), { [WRITTEN_HERE]: true });
}

const identifier = (value) =>
  typeof value === 'string' && IDENTIFIER.test(value) ? value : undefined;

/** The call sites in a stack, with the message (which can be many lines) cut out. */
function frames({ stack, message }) {
  if (typeof stack !== 'string') return undefined;
  const start = message ? stack.indexOf(message) : -1;
  const rest = start === -1 ? stack : stack.slice(start + message.length);
  const lines = rest.split('\n').filter((line) => FRAME.test(line));
  return lines.length ? lines.slice(0, FRAMES_MAX).join('\n') : undefined;
}

/**
 * The pino serializer for the `err` key. A string is kept only if it is a bare name
 * (`err: err.name`); anything that reads like a sentence is dropped.
 */
export function safeError(value) {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'object') return identifier(value) ?? '[omitted]';
  // pino-http hands over its own copy, with the original as `raw`.
  const err = value.raw ?? value;
  const code = typeof err.code === 'number' ? err.code : identifier(err.code);
  const status = err.status ?? err.statusCode;
  const stack = frames(err);
  return {
    name: identifier(err.name) ?? identifier(value.type) ?? 'Error',
    ...(code !== undefined && { code }),
    ...(Number.isInteger(status) && { status }),
    ...(stack && { stack }),
    ...(err[WRITTEN_HERE] && { message: err.message }),
  };
}
