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
  // Phase 13: an administrator suspended or reactivated an account.
  USER_SUSPENDED: 'USER_SUSPENDED',
  USER_REACTIVATED: 'USER_REACTIVATED',
  ORG_CREATED: 'ORG_CREATED',
  ORG_RESUBMITTED: 'ORG_RESUBMITTED',
  ORG_APPROVED: 'ORG_APPROVED',
  ORG_REJECTED: 'ORG_REJECTED',
  ORG_SUSPENDED: 'ORG_SUSPENDED',
  ORG_REACTIVATED: 'ORG_REACTIVATED',
  ORG_MEMBER_JOINED: 'ORG_MEMBER_JOINED',
  ORG_MEMBER_ROLE_CHANGED: 'ORG_MEMBER_ROLE_CHANGED',
  ORG_MEMBER_REMOVED: 'ORG_MEMBER_REMOVED',
  ORG_DELETED: 'ORG_DELETED',
  CHALLENGE_CREATED: 'CHALLENGE_CREATED',
  CHALLENGE_VERSION_CREATED: 'CHALLENGE_VERSION_CREATED',
  CHALLENGE_DRAFT_DISCARDED: 'CHALLENGE_DRAFT_DISCARDED',
  CHALLENGE_TESTS_CHANGED: 'CHALLENGE_TESTS_CHANGED',
  CHALLENGE_PUBLISHED: 'CHALLENGE_PUBLISHED',
  CHALLENGE_ARCHIVED: 'CHALLENGE_ARCHIVED',
  CHALLENGE_DELETED: 'CHALLENGE_DELETED',
  // Phase 8: an administrator asked for a version's reference solution to be checked.
  CHALLENGE_VALIDATION_REQUESTED: 'CHALLENGE_VALIDATION_REQUESTED',
  // Phase 9: an administrator, or the rebuild command, asked for evidence to be recalculated.
  EVIDENCE_RECALCULATION_REQUESTED: 'EVIDENCE_RECALCULATION_REQUESTED',
});

/** What an audit entry is about (auditLogs.targetType). */
export const AUDIT_TARGET_TYPES = Object.freeze({
  ORGANIZATION: 'ORGANIZATION',
  CHALLENGE: 'CHALLENGE',
  /** A person: account deletion removes the reference. */
  STUDENT: 'STUDENT',
  /** A student or employer account: account deletion also removes any reason given. */
  USER: 'USER',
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
 * Evidence states (docs/evidence-rules.md). CLAIMED is self-declared; the evidence
 * engine computes the others. Clients can never set a status.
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

// ---------------------------------------------------------------------------
// Phase 5: organizations
// ---------------------------------------------------------------------------

/**
 * Admin review lifecycle (P5-1, P5-3):
 *   PENDING → ACTIVE (approve) | REJECTED (reject); REJECTED → PENDING (resubmit);
 *   ACTIVE ⇄ SUSPENDED. Only ACTIVE organizations may discover candidates.
 */
export const ORG_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACTIVE: 'ACTIVE',
  REJECTED: 'REJECTED',
  SUSPENDED: 'SUSPENDED',
});

export const ORG_ROLES = Object.freeze({ OWNER: 'OWNER', RECRUITER: 'RECRUITER' });

export const INVITE_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED',
});

export const ORG_LIMITS = Object.freeze({
  NAME_MIN: 2,
  NAME_MAX: 120,
  DESCRIPTION_MAX: 2000,
  REASON_MAX: 500,
  INVITE_LIFETIME_MS: 7 * 24 * 60 * 60 * 1000,
  /** How long an invite is kept after it expires, before the database removes it. */
  INVITE_RETENTION_SECONDS: 30 * 24 * 60 * 60,
});

/** Phase 12: an organization's shortlist and notes. */
export const SHORTLIST_LIMITS = Object.freeze({
  NOTE_MAX: 4000,
  NOTES_PER_CANDIDATE: 50,
  /** Candidates side by side (decision D3). */
  COMPARE_MIN: 2,
  COMPARE_MAX: 4,
});

// ---------------------------------------------------------------------------
// Phase 6: challenges
// ---------------------------------------------------------------------------

/**
 * DRAFT (never published) → PUBLISHED → ARCHIVED (one way, P6-9). A published
 * challenge stays PUBLISHED while a newer version is being drafted.
 */
export const CHALLENGE_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  ARCHIVED: 'ARCHIVED',
});

/** A version is edited while DRAFT and frozen once PUBLISHED (P6-5). */
export const VERSION_STATE = Object.freeze({ DRAFT: 'DRAFT', PUBLISHED: 'PUBLISHED' });

export const DIFFICULTY = Object.freeze({ EASY: 'EASY', MEDIUM: 'MEDIUM', HARD: 'HARD' });

/** PUBLIC test cases are the examples students see (P6-6). HIDDEN ones never leave the server. */
export const TEST_VISIBILITY = Object.freeze({ PUBLIC: 'PUBLIC', HIDDEN: 'HIDDEN' });

/** Submission languages. Each maps to a LANGUAGE skill through `skills.languageKey` (E3). */
export const LANGUAGES = Object.freeze(['cpp17']);

/** The umbrella skill the server tags on every challenge (P6-8). */
export const UMBRELLA_SKILL_SLUG = 'dsa';

/** Limits (P6-13). How tests are executed within them: docs/execution-security.md §3. */
export const CHALLENGE_LIMITS = Object.freeze({
  TITLE_MIN: 3,
  TITLE_MAX: 120,
  SLUG_MAX: 80,
  /** The most stack a program has: the sandbox runtime's limit (P8-10). */
  STACK_MB_MAX: 128,
  STATEMENT_MAX: 20_000,
  SECTION_MAX: 5_000,
  EXPLANATION_MAX: 2_000,
  CHANGE_NOTE_MAX: 500,
  REFERENCE_MAX_BYTES: 64 * 1024,
  TIME_MS_MIN: 100,
  TIME_MS_MAX: 5_000,
  TIME_MS_DEFAULT: 1_000,
  MEMORY_MB_MIN: 16,
  MEMORY_MB_MAX: 512,
  MEMORY_MB_DEFAULT: 256,
  TOPICS_MAX: 5,
  TESTS_MAX: 50,
  PUBLIC_TESTS_MAX: 10,
  /** Per field (input, expected output), in bytes. */
  TEST_BYTES_MAX: 1024 * 1024,
  PUBLIC_TEST_BYTES_MAX: 16 * 1024,
  TOTAL_INPUT_BYTES_MAX: 20 * 1024 * 1024,
  PREVIEW_CHARS: 200,
});

// ---------------------------------------------------------------------------
// Phase 7: submissions (docs/submission-lifecycle.md)
// ---------------------------------------------------------------------------

/**
 * Where a submission is in processing. Not a verdict.
 *   QUEUED          waiting for a worker (also between claims)
 *   PROCESSING      a worker holds a lease on it; says nothing about execution
 *   COMPLETED       evaluated: it has a verdict. Final
 *   INTERNAL_ERROR  the platform gave up on this record; never the student's fault
 */
export const SUBMISSION_STATE = Object.freeze({
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

/** Why a submission is INTERNAL_ERROR. */
export const SUBMISSION_FAILURE = Object.freeze({
  /** Taken too many times without a result. */
  CLAIMS_EXHAUSTED: 'CLAIMS_EXHAUSTED',
  /** Evaluation failed repeatedly although the sandbox was healthy. */
  EVALUATION_FAULTS: 'EVALUATION_FAULTS',
});

/**
 * The result of judging a student's code. A platform failure is never a verdict: it
 * is the INTERNAL_ERROR state, with no verdict (P8-8).
 */
export const VERDICT = Object.freeze({
  ACCEPTED: 'ACCEPTED',
  WRONG_ANSWER: 'WRONG_ANSWER',
  COMPILATION_ERROR: 'COMPILATION_ERROR',
  TIME_LIMIT_EXCEEDED: 'TIME_LIMIT_EXCEEDED',
  RUNTIME_ERROR: 'RUNTIME_ERROR',
  MEMORY_LIMIT_EXCEEDED: 'MEMORY_LIMIT_EXCEEDED',
});

/** Why an evaluation exists. Regrading arrives in Phase 13. */
export const EVALUATION_REASON = Object.freeze({ INITIAL: 'INITIAL', RETRY: 'RETRY' });

/** What is kept of an evaluation. */
export const EVALUATION_LIMITS = Object.freeze({
  /** Sanitized compiler messages. */
  COMPILE_OUTPUT_BYTES_MAX: 16 * 1024,
  /** What the program printed, kept for PUBLIC tests only. */
  OUTPUT_PREVIEW_BYTES_MAX: 2 * 1024,
});

/** The result of checking a published version's reference solution (P8-6). */
export const VALIDATION_STATUS = Object.freeze({ PASSED: 'PASSED', FAILED: 'FAILED' });
/** Why a version couldn't be validated. */
export const VALIDATION_FAILURES = Object.freeze([
  'NO_REFERENCE_SOLUTION',
  'COMPILATION_FAILED',
  'TESTS_FAILED',
]);

export const SUBMISSION_LIMITS = Object.freeze({
  /** Encoded as UTF-8. */
  SOURCE_BYTES_MAX: 64 * 1024,
  /** Submitting and retrying share both limits (S6). */
  PER_MINUTE: 5,
  PER_DAY: 100,
  PAGE_DEFAULT: 20,
  PAGE_MAX: 50,
  /**
   * Worker claims per record (P7-4, P8-5). Counted when claimed, never reset. A hard
   * stop against endless loops; outages don't use claims, because an unhealthy
   * worker doesn't take work.
   */
  CLAIMS_MAX: 10,
  /** Evaluations that failed on a healthy sandbox, possibly because of the submission. */
  FAULTS_MAX: 3,
});

export const SUBMISSION_TIMING = Object.freeze({
  /** How long a claim lasts without being renewed, and how often it is renewed. */
  LEASE_MS: 120_000,
  HEARTBEAT_MS: 30_000,
  /** Wait before a released submission is offered again; doubles per claim used. */
  RELEASE_BACKOFF_MS: 15_000,
  RELEASE_BACKOFF_MAX_MS: 5 * 60_000,
  /** After a delivery, when to check the job still exists; doubles up to the maximum. */
  REDELIVERY_MS: 60_000,
  REDELIVERY_MAX_MS: 5 * 60_000,
  /** Wait after a delivery that failed. */
  DELIVERY_RETRY_MS: 15_000,
  /** How long the API waits for the queue before answering anyway. */
  DELIVERY_TIMEOUT_MS: 2_000,
});

// ---------------------------------------------------------------------------
// Phase 9: evidence (docs/evidence-rules.md)
// ---------------------------------------------------------------------------

/**
 * How far a student's own results go for a skill, by counts alone. The status shown
 * also depends on how many challenges are available, which is applied when reading.
 */
export const EVIDENCE_LEVEL = Object.freeze({ ASSESSED: 1, PASSED: 2, COUNTS_MET: 3 });

export const EVIDENCE_TIMING = Object.freeze({
  /** Wait after a failed recalculation; doubles up to the maximum, never gives up. */
  RETRY_MS: 2_000,
  RETRY_MAX_MS: 5 * 60_000,
  /** Students recalculated per turn of the worker's loop. */
  BATCH: 20,
});

// ---------------------------------------------------------------------------
// Phase 13: administration
// ---------------------------------------------------------------------------

export const ADMIN_LIMITS = Object.freeze({
  /** Why an account was suspended. */
  REASON_MAX: 500,
  SEARCH_MAX: 100,
  PAGE_DEFAULT: 20,
  PAGE_MAX: 50,
  /** Account changes and rebuild requests per administrator. */
  WRITES_PER_MINUTE: 30,
});

// ---------------------------------------------------------------------------
// Phase 14: skill guidance. Advisory only: nothing here changes a result.
// ---------------------------------------------------------------------------

export const INSIGHT_LIMITS = Object.freeze({
  /** Challenges the server chooses before any model sees them. */
  CANDIDATES_MAX: 12,
  RECOMMENDATIONS_MAX: 5,
  /** Generations per student (A8). */
  PER_HOUR: 3,
  PER_DAY: 6,
  /** How long consent and the latest analysis are kept (A7). */
  RETENTION_MS: 90 * 24 * 60 * 60 * 1000,
  /** What a student agreed to. Change it when what is sent or who gets it changes. */
  CONSENT_VERSION: '2026-12',
});

/** What a student's results say about a skill. Not an evidence status; never stored. */
export const SKILL_GROUP = Object.freeze({
  DEMONSTRATED: 'DEMONSTRATED',
  PARTIAL: 'PARTIAL',
  FAILED: 'FAILED',
  /** Unknown, not a weakness. */
  NOT_ASSESSED: 'NOT_ASSESSED',
  NOT_ASSESSABLE: 'NOT_ASSESSABLE',
});

/** A "recalculate everyone" request (EvidenceRebuild). */
export const EVIDENCE_REBUILD_STATUS = Object.freeze({
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  COMPLETED: 'COMPLETED',
});
/** Students marked per turn of the worker's loop. */
export const EVIDENCE_REBUILD_BATCH = 100;

/**
 * The worker's sign of life in Redis, read only by the admin operations page. It
 * says a process is running and when its loops last finished, not that jobs succeed.
 */
export const HEARTBEAT = Object.freeze({
  PREFIX: 'ops:heartbeat:',
  INTERVAL_MS: 15_000,
  /** Gone after three missed beats. */
  TTL_MS: 45_000,
  /** A loop that hasn't finished a turn for this long (or 3 intervals) is failing. */
  LOOP_STALE_MS: 300_000,
});
/**
 * What a worker says about one thing it does. `ok` for a consumer means it is taking
 * jobs (and its last email attempt, if any, worked), not that every job succeeds.
 */
export const CAPABILITY_STATE = Object.freeze({
  STARTING: 'starting',
  OK: 'ok',
  FAILING: 'failing',
  STOPPED: 'stopped',
  /** Turned off by configuration (email without a provider): not a fault. */
  DISABLED: 'disabled',
});
/** Days of email delivery counts the operations page adds up. */
export const EMAIL_STATS_DAYS = 7;
/** What a worker with the execution role last saw of its sandbox. */
export const SANDBOX_STATE = Object.freeze({
  READY: 'ready',
  UNAVAILABLE: 'unavailable',
  NOT_CONFIGURED: 'not-configured',
});
