/**
 * Standard success envelope: { data, meta? }.
 * The matching error envelope ({ error: { code, message, details?, requestId } })
 * is produced only by middleware/errorHandler.js.
 */
export function sendSuccess(res, data, { status = 200, meta } = {}) {
  const body = meta === undefined ? { data } : { data, meta };
  return res.status(status).json(body);
}

export function sendError(res, { status, code, message, details, requestId }) {
  const error = { code, message, requestId };
  if (details !== undefined) error.details = details;
  return res.status(status).json({ error });
}
