import { ZodError } from 'zod';
import { AppError } from '../lib/AppError.js';
import { sendError } from '../lib/response.js';

/**
 * The single place where errors become HTTP responses. Express 5 forwards both
 * thrown errors and rejected promises from async handlers here automatically.
 *
 * Known errors map to specific codes; anything unknown becomes a generic 500 so
 * stack traces and internal messages never reach the client.
 */
export function errorHandler(logger) {
  // Express recognises error middleware by its four parameters.
  return (err, req, res, _next) => {
    // Too late to answer. Not passed on: Express would print the whole error.
    if (res.headersSent) {
      logger.error({ err, requestId: req.id }, 'Error after the response started');
      return req.socket.destroy();
    }

    const requestId = req.id;

    if (err instanceof AppError) {
      return sendError(res, {
        status: err.status,
        code: err.code,
        message: err.message,
        details: err.details,
        requestId,
      });
    }

    if (err instanceof ZodError) {
      return sendError(res, {
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        requestId,
      });
    }

    // Errors raised by express.json() body parsing
    if (err.type === 'entity.parse.failed') {
      return sendError(res, {
        status: 400,
        code: 'INVALID_JSON',
        message: 'Request body is not valid JSON',
        requestId,
      });
    }
    if (err.type === 'entity.too.large') {
      return sendError(res, {
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body is too large',
        requestId,
      });
    }

    logger.error({ err, requestId }, 'Unhandled error');
    return sendError(res, {
      status: 500,
      code: 'INTERNAL',
      message: 'An unexpected error occurred',
      requestId,
    });
  };
}
