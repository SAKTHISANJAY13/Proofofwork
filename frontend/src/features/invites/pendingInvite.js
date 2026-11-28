/**
 * The invitation token being acted on, held in MEMORY ONLY so it survives moving to
 * the sign-in or registration pages and back. Never written to storage, history, a
 * URL or a log: reloading the app forgets it, and the email link brings it back.
 */
let token = null;

export const pendingInvite = {
  get: () => token,
  set(value) {
    token = value;
  },
  clear() {
    token = null;
  },
};

/** The server accepts 20–128 characters; real tokens are URL-safe base64. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
