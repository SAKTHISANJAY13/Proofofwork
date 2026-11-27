import { sendSuccess, sendError } from '../../lib/response.js';

/**
 * Health endpoints report service state without exposing configuration:
 * no URIs, hostnames, versions or error messages from dependencies.
 *
 * @param {{ getDbState: () => string, pingDb: () => Promise<boolean>,
 *           getRedisState: () => string, pingRedis: () => Promise<boolean> }} deps
 */
export function createHealthController({ getDbState, pingDb, getRedisState, pingRedis }) {
  return {
    /** Liveness: the process is up. Always 200; reports dependency state for humans. */
    live(_req, res) {
      const services = { mongodb: getDbState(), redis: getRedisState() };
      const ok = services.mongodb === 'connected' && services.redis === 'connected';
      return sendSuccess(res, {
        status: ok ? 'ok' : 'degraded',
        uptimeSeconds: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
        services,
      });
    },

    /** Readiness: can this instance serve real traffic? 503 if a dependency is down. */
    async ready(req, res) {
      const [mongoOk, redisOk] = await Promise.all([pingDb(), pingRedis()]);
      if (!mongoOk || !redisOk) {
        return sendError(res, {
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'A required dependency is unavailable',
          details: { services: { mongodb: getDbState(), redis: getRedisState() } },
          requestId: req.id,
        });
      }
      return sendSuccess(res, {
        status: 'ready',
        services: { mongodb: 'connected', redis: 'connected' },
      });
    },
  };
}
