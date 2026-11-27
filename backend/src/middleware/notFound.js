import { AppError } from '../lib/AppError.js';

/** Any request that reached this point matched no route. */
export function notFound(req, _res, next) {
  next(new AppError('NOT_FOUND', 404, `Route not found: ${req.method} ${req.path}`));
}
