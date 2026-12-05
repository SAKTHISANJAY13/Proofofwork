import { useSyncExternalStore } from 'react';

/**
 * Whether the server says it can't deliver email (X-Email-Delivery, api-contracts §1),
 * as of its latest answer. Pages that would promise an email ask after the request; a
 * page that can be opened directly uses the hook, because its first answer may come
 * after it is drawn.
 */
let unavailable = false;
const listeners = new Set();

export function noteEmailDelivery(headers) {
  const next = headers?.['x-email-delivery'] === 'unavailable';
  if (next === unavailable) return;
  unavailable = next;
  listeners.forEach((listener) => listener());
}

export const isEmailUnavailable = () => unavailable;

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useEmailUnavailable = () => useSyncExternalStore(subscribe, isEmailUnavailable);
