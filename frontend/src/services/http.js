import axios from 'axios';
import { requestTimeoutMs } from '../config/hosting.js';
import { noteEmailDelivery } from './emailDelivery.js';
import { refreshSession } from './sessionRefresh.js';

/**
 * The one HTTP client for the whole frontend. Feature modules import `http` (or the
 * feature api.js built on it) instead of calling axios directly, so credentials,
 * CSRF, session refresh and error shape live in exactly one place.
 */
export const http = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL ?? '/api',
  // Send cookies with every request (auth uses HTTP-only cookies).
  withCredentials: true,
  timeout: requestTimeoutMs(),
  headers: { Accept: 'application/json' },
});

/**
 * A normalized API error, built from the backend's standard error envelope
 * ({ error: { code, message, details, requestId } }) or from a network failure.
 */
export class ApiError extends Error {
  constructor({ status, code, message, details, requestId }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

export function toApiError(err) {
  if (err instanceof ApiError) return err;
  const body = err.response?.data?.error;
  if (body) {
    return new ApiError({ status: err.response.status, ...body });
  }
  if (err.response) {
    return new ApiError({
      status: err.response.status,
      code: 'HTTP_ERROR',
      message: `Request failed with status ${err.response.status}`,
    });
  }
  return new ApiError({
    status: 0,
    code: 'NETWORK_ERROR',
    message: 'Could not reach the ProofWork API',
  });
}

/** Read a (non-HttpOnly) cookie. Only pw_csrf is readable by design. */
export function readCookie(name) {
  const entry = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : undefined;
}

/**
 * Session lifecycle events for AuthProvider:
 *   'expired': the session ended (refresh failed or the server no longer
 *              recognizes it). The UI signs the user out.
 */
export const sessionEvents = new EventTarget();

const UNSAFE_METHODS = new Set(['post', 'put', 'patch', 'delete']);
// Endpoints that must never trigger an automatic refresh-and-retry.
const NO_REFRESH = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/csrf',
  '/auth/verify-email',
  '/auth/forgot-password',
  '/auth/reset-password',
]);

let csrfRequest = null;
/** Fetch a CSRF token (sets the pw_csrf cookie). Concurrent callers share one request. */
export function fetchCsrfToken() {
  csrfRequest ??= http.get('/auth/csrf', { skipAuthRetry: true }).finally(() => {
    csrfRequest = null;
  });
  return csrfRequest;
}

// Request: attach the CSRF token to every state-changing request (double submit).
http.interceptors.request.use(async (config) => {
  if (UNSAFE_METHODS.has(config.method)) {
    if (!readCookie('pw_csrf')) await fetchCsrfToken();
    config.headers.set('X-CSRF-Token', readCookie('pw_csrf') ?? '');
  }
  return config;
});

// Response: normalize errors; recover from a stale CSRF token or an expired access
// token by retrying the original request exactly once.
http.interceptors.response.use(
  (response) => {
    noteEmailDelivery(response.headers);
    return response;
  },
  async (error) => {
    // Errors say it too: a signed-out visitor's first answer is a 401.
    if (error.response) noteEmailDelivery(error.response.headers);
    const apiError = toApiError(error);
    const config = error.config;
    if (!config) throw apiError;

    // The CSRF token was bound to a session that no longer exists: get a new one, retry.
    if (apiError.code === 'CSRF_INVALID' && !config.csrfRetried) {
      config.csrfRetried = true;
      await fetchCsrfToken();
      return http(config);
    }

    // The 15-minute access token expired: refresh the session once, then retry.
    if (
      apiError.code === 'TOKEN_EXPIRED' &&
      !config.authRetried &&
      !config.skipAuthRetry &&
      !NO_REFRESH.has(config.url)
    ) {
      config.authRetried = true;
      try {
        await refreshSession(() => http.post('/auth/refresh', null, { skipAuthRetry: true }));
      } catch (refreshError) {
        // A network problem is not a logout; anything else means the session is over.
        if (toApiError(refreshError).code !== 'NETWORK_ERROR') {
          sessionEvents.dispatchEvent(new Event('expired'));
        }
        throw apiError;
      }
      return http(config);
    }

    // The server no longer recognizes the session (revoked, password changed elsewhere).
    if (
      apiError.code === 'UNAUTHENTICATED' &&
      !config.skipAuthRetry &&
      !NO_REFRESH.has(config.url)
    ) {
      sessionEvents.dispatchEvent(new Event('expired'));
    }
    throw apiError;
  },
);
