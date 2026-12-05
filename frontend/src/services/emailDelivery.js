/**
 * Whether the server says it can't deliver email (X-Email-Delivery, api-contracts §1),
 * as of its latest answer. Pages that would promise an email ask after the request.
 */
let unavailable = false;

export function noteEmailDelivery(headers) {
  unavailable = headers?.['x-email-delivery'] === 'unavailable';
}

export const isEmailUnavailable = () => unavailable;
