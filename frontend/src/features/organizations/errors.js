import { errorMessage } from '../../services/errors.js';

/** Wording for limits the generic "wait a few minutes" message would get wrong. */
export function submitErrorMessage(error) {
  return error?.code === 'RATE_LIMITED'
    ? 'You can send an organization for review 5 times an hour. Please try again later.'
    : errorMessage(error);
}

export function inviteErrorMessage(error) {
  switch (error?.code) {
    case 'RATE_LIMITED':
      return 'Your organization has reached its limit of 20 invitations a day. Try again tomorrow.';
    case 'SERVICE_UNAVAILABLE':
      return "The invitation couldn't be sent. Please try again shortly.";
    default:
      return errorMessage(error);
  }
}
