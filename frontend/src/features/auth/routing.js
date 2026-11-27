/** Where each role lands after signing in. */
export const HOME_BY_ROLE = Object.freeze({
  STUDENT: '/student',
  EMPLOYER: '/employer',
  ADMIN: '/admin',
});

export function homePathFor(user) {
  return (user && HOME_BY_ROLE[user.role]) || '/';
}

/**
 * Only allow redirects to paths on this site. Blocks open redirects such as
 * ?next=//evil.example or ?next=https://evil.example or ?next=/\evil.example.
 */
export function safeNextPath(next) {
  if (typeof next !== 'string' || !next.startsWith('/')) return null;
  if (next.startsWith('//') || next.startsWith('/\\')) return null;
  return next;
}
