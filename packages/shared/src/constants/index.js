/** Enums shared by the API and the worker. One definition, used by models and validators. */

export const ROLES = Object.freeze({ STUDENT: 'STUDENT', EMPLOYER: 'EMPLOYER', ADMIN: 'ADMIN' });
/** Roles a person can pick at registration. ADMIN is only created by the CLI script (S7). */
export const SELF_REGISTRATION_ROLES = Object.freeze([ROLES.STUDENT, ROLES.EMPLOYER]);

/** No DELETED status: account deletion is a hard delete (R5). */
export const USER_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', SUSPENDED: 'SUSPENDED' });

export const SESSION_REVOKE_REASONS = Object.freeze({
  LOGOUT: 'LOGOUT',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  PASSWORD_RESET: 'PASSWORD_RESET',
  REFRESH_REUSE: 'REFRESH_REUSE',
  ACCOUNT_DELETED: 'ACCOUNT_DELETED',
  SUSPENDED: 'SUSPENDED',
});

export const AUTH_TOKEN_PURPOSE = Object.freeze({
  VERIFY_EMAIL: 'VERIFY_EMAIL',
  RESET_PASSWORD: 'RESET_PASSWORD',
});

export const AUDIT_ACTIONS = Object.freeze({
  ACCOUNT_DELETED: 'ACCOUNT_DELETED',
  ADMIN_CREATED: 'ADMIN_CREATED',
});

/** Session and token lifetimes (R4, Q2, Q5). */
export const AUTH_LIFETIMES = Object.freeze({
  ACCESS_TOKEN_MS: 15 * 60 * 1000,
  REFRESH_TOKEN_MS: 7 * 24 * 60 * 60 * 1000,
  SESSION_ABSOLUTE_MS: 30 * 24 * 60 * 60 * 1000,
  REFRESH_GRACE_MS: 10 * 1000,
  VERIFY_EMAIL_TOKEN_MS: 24 * 60 * 60 * 1000,
  RESET_PASSWORD_TOKEN_MS: 30 * 60 * 1000,
});

// ---------------------------------------------------------------------------
// Phase 4: skills, profiles, claims
// ---------------------------------------------------------------------------

/** INACTIVE skills can't be newly claimed; existing claims and evidence stay intact (P4-3). */
export const SKILL_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE' });

/** See docs/evidence-rules.md §9. CLAIM_ONLY skills have no challenges ("not yet assessable"). */
export const SKILL_KIND = Object.freeze({
  LANGUAGE: 'LANGUAGE',
  UMBRELLA: 'UMBRELLA',
  TOPIC: 'TOPIC',
  CLAIM_ONLY: 'CLAIM_ONLY',
});

export const SKILL_CATEGORIES = Object.freeze([
  'Languages',
  'Algorithms & Data Structures',
  'CS Fundamentals',
  'Web Development',
  'Databases',
  'Tools',
]);

/**
 * Evidence states (docs/evidence-rules.md). Phase 4 only ever reports CLAIMED; the
 * evidence engine (Phase 9) computes the others. Clients can never set a status.
 */
export const EVIDENCE_STATUS = Object.freeze({
  CLAIMED: 'CLAIMED',
  ASSESSED: 'ASSESSED',
  PARTIALLY_DEMONSTRATED: 'PARTIALLY_DEMONSTRATED',
  DEMONSTRATED: 'DEMONSTRATED',
});

export const PROFILE_LIMITS = Object.freeze({
  MAX_CLAIMED_SKILLS: 30, // P4-9
  GRADUATION_YEAR_MIN: 1990,
  GRADUATION_YEAR_AHEAD: 8, // current year + 8
});
