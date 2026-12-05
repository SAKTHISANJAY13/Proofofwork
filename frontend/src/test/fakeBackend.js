import { AxiosError } from 'axios';
import { http } from '../services/http.js';

export const NETWORK_ERROR = Symbol('network error');

/**
 * Replaces the HTTP client's transport with an in-memory fake backend, so tests run
 * the REAL client (interceptors, CSRF, refresh) and the real pages, without a server.
 * `routes` maps "METHOD /path" to a handler returning { status, data } (or
 * NETWORK_ERROR). Every call is recorded in `calls`.
 */
export function installFakeBackend(routes = {}) {
  const calls = [];
  http.defaults.adapter = async (config) => {
    const method = config.method.toUpperCase();
    const body =
      typeof config.data === 'string' && config.data ? JSON.parse(config.data) : config.data;
    const call = {
      method,
      path: config.url,
      uri: http.getUri(config), // the address actually requested, with its query
      body,
      params: config.params,
      headers: config.headers.toJSON(),
      withCredentials: config.withCredentials,
      csrf: config.headers.get('X-CSRF-Token'),
    };
    calls.push(call);

    const handler = routes[`${method} ${config.url}`];
    const out = handler
      ? await handler(call, calls)
      : {
          status: 404,
          data: { error: { code: 'NOT_FOUND', message: `No fake for ${method} ${config.url}` } },
        };

    if (out === NETWORK_ERROR)
      throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config, {});
    const response = {
      data: out.data ?? '',
      status: out.status,
      statusText: '',
      headers: out.headers ?? {},
      config,
      request: {},
    };
    if (out.status >= 200 && out.status < 300) return response;
    throw new AxiosError('Request failed', AxiosError.ERR_BAD_RESPONSE, config, {}, response);
  };
  return {
    calls,
    routes,
    count: (key) => calls.filter((c) => `${c.method} ${c.path}` === key).length,
  };
}

export const ok = (data, status = 200) => ({ status, data: data === undefined ? '' : { data } });
export const noContent = () => ({ status: 204 });
export const fail = (status, code, message = code, details) => ({
  status,
  data: { error: { code, message, details, requestId: 'req-test' } },
});

/** Simulate the server setting the readable CSRF cookie. */
export function setCsrfCookie(value = 'csrf-anon') {
  document.cookie = `pw_csrf=${value}; path=/`;
}

export function clearCookies() {
  for (const c of document.cookie.split('; ').filter(Boolean)) {
    document.cookie = `${c.split('=')[0]}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
}

export const student = {
  id: 'u1',
  email: 'ada@example.com',
  fullName: 'Ada Lovelace',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerified: true,
};
export const employer = {
  ...student,
  id: 'u2',
  email: 'grace@example.com',
  fullName: 'Grace Hopper',
  role: 'EMPLOYER',
};

/** Baseline routes: anonymous visitor with a working CSRF endpoint. */
export function baseRoutes(overrides = {}) {
  return {
    'GET /auth/csrf': () => (setCsrfCookie(), ok({ csrfToken: 'csrf-anon' })),
    'GET /auth/me': () => fail(401, 'UNAUTHENTICATED', 'Authentication required'),
    ...overrides,
  };
}
