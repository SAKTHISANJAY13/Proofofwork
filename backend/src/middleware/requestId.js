import { randomUUID } from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Give every request an ID (reusing a well-formed incoming X-Request-Id, e.g. from a
 * proxy) and echo it back. The same ID appears in logs and in error responses, so a
 * user-reported error can be matched to its log lines.
 */
export function requestId() {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  };
}
