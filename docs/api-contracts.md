# API Contracts — ProofWork

Base path: `/api`. All bodies are JSON. Every endpoint validates `params`, `query` and `body` with strict zod schemas (unknown keys are rejected).

## 1. Conventions

### Success
```json
{ "data": { ... }, "meta": { "nextCursor": "eyJ...", "limit": 20 } }
```
`meta` appears only on lists.

### Error
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Human-readable summary", "details": [{ "path": "email", "message": "Invalid email" }], "requestId": "01J..." } }
```

| HTTP | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | zod failure |
| 401 | `UNAUTHENTICATED` / `TOKEN_EXPIRED` | no or invalid cookie / access token expired (client refreshes) |
| 403 | `FORBIDDEN`, `CSRF_INVALID`, `EMAIL_NOT_VERIFIED`, `ORG_NOT_ACTIVE`, `ACCOUNT_SUSPENDED` | |
| 400 | `WEAK_PASSWORD`, `TOKEN_INVALID`, `INVALID_JSON` | password policy; email links; malformed body |
| 401 | `INVALID_CREDENTIALS`, `REFRESH_INVALID` | wrong email or password; refresh failed |
| 409 | `ALREADY_VERIFIED` | resend after verification |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | state-changing request with a non-JSON body |
| 404 | `NOT_FOUND` | Also returned in place of 403 when merely confirming that something exists would leak information (e.g., a candidate who isn't discoverable) |
| 409 | `CONFLICT` | unique violation, invalid state transition |
| 413 | `PAYLOAD_TOO_LARGE` | body > limit (source > 64 KB) |
| 429 | `RATE_LIMITED` | includes a `Retry-After` header |
| 503 | `EXECUTION_UNAVAILABLE` | `EXECUTION_ENABLED=false` |
| 500 | `INTERNAL` | no internals in the message |

### Pagination
Cursor-based. `?limit=` (default 20, max 50) and `&cursor=<opaque>`. The cursor is base64url JSON of `{sortValue, _id}`, signed with an HMAC so it can't be tampered with. `meta.nextCursor` is `null` on the last page. Totals are not returned on large collections.

### Auth legend
`public` · `auth` (any logged-in active user) · `student` · `employer` · `employer+org` (member of an ACTIVE organization, verified email) · `owner` (OWNER of that organization) · `admin`. `verified` = `emailVerifiedAt` required.

All unsafe methods (POST/PUT/PATCH/DELETE) require the `X-CSRF-Token` header to match the `pw_csrf` cookie (see [auth-design.md](auth-design.md)).

---

## 2. Auth — `/api/auth` (implemented in Phase 3)

All POSTs need the CSRF header, including the public ones (see `/csrf`). Behavior is detailed in [auth-design.md](auth-design.md).

| # | Method | Path | Auth | Body | Success | Errors |
|---|---|---|---|---|---|---|
| A1 | GET | `/csrf` | public | — | `200 {csrfToken}` + `pw_csrf` cookie, bound to the current session or anonymous | — |
| A2 | POST | `/register` | public | `{email, password, fullName (2–100), role: STUDENT\|EMPLOYER}` | **always `202 {message: "Check your email to continue."}`**, for new and existing emails alike. **No session cookies** (Q1) | `400 VALIDATION_ERROR` (shape only, never "email taken") · `400 WEAK_PASSWORD` · `429` · `503` (queue or Redis down; same for every email) |
| A3 | POST | `/verify-email` | public | `{token}` | `204` | `400 TOKEN_INVALID` (same for unknown, used, cancelled and expired) |
| A4 | POST | `/verify-email/resend` | auth | — | `204`; older tokens cancelled | `409 ALREADY_VERIFIED` · `429` (3/h per user) |
| A5 | POST | `/login` | public | `{email, password}` | `200 {user}` + `pw_at`, `pw_rt` and a rotated `pw_csrf` | `401 INVALID_CREDENTIALS` (same for unknown email and wrong password) · `403 ACCOUNT_SUSPENDED` (only after a correct password) · `429` |
| A6 | POST | `/refresh` | `pw_rt` cookie | — | `204` + rotated cookies. Duplicates within 10 s get the **same** new token | `401 REFRESH_INVALID`. Cookies cleared, anonymous `pw_csrf` issued. Reuse after the grace window revokes the session |
| A7 | POST | `/logout` | none needed | — | `204`. Revokes the session (found from `pw_at` or `pw_rt`), clears cookies, anonymous `pw_csrf`. Safe to repeat | — |
| A8 | GET | `/me` | auth | — | `200 {user: {id, email, fullName, role, status, emailVerified}, profile: null, org: null}`. `profile` and `org` are filled in by Phases 4 and 5 | `401 TOKEN_EXPIRED` (client refreshes) · `401 UNAUTHENTICATED` · `403 ACCOUNT_SUSPENDED` |
| A9 | POST | `/forgot-password` | public | `{email}` | **always `204`** | `429` |
| A10 | POST | `/reset-password` | public | `{token, newPassword}` | `204`. Revokes **all** sessions, marks the email verified, **no automatic login** (decision A) | `400 TOKEN_INVALID` · `400 WEAK_PASSWORD` (the token is not consumed) |
| A11 | POST | `/change-password` | auth | `{currentPassword, newPassword}` | `200 {user}`. Revokes **every** session including this one, issues a **new session** to this device (Q3) | `401 INVALID_CREDENTIALS` · `400 WEAK_PASSWORD` · `429` (5/15 min) |

**Password rules (R4, Q4):**
- 12–128 characters, counted as Unicode characters after NFKC normalization.
- No character-class rules.
- Rejected if it's one of the 1,000 most common passwords of 12+ characters (case-insensitive), or equals the email or the part before the `@`.

**User object** (the only shape in which a user leaves the API): `{id, email, fullName, role, status, emailVerified}`.

## 3. Account — `/api/users` (implemented in Phase 3)

| # | Method | Path | Auth | Body | Success | Errors |
|---|---|---|---|---|---|---|
| U1 | DELETE | `/me` | auth (not admin) | `{password, confirm: "DELETE"}` | `204`. Sessions revoked first, then a hard delete in one transaction (database-design §4). Cookies cleared, anonymous `pw_csrf` | `401 INVALID_CREDENTIALS` · `400 VALIDATION_ERROR` (confirmation missing or wrong) · `403 FORBIDDEN` (admin) · `429` (5/15 min) |

## 4. Student — `/api/students/me`

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| GET | `/profile` | student | — | full own profile |
| PATCH | `/profile` | student | partial `{fullName, headline, bio, education, links, location}` | profile; enqueues `rebuild-candidate` |
| PATCH | `/visibility` | student | `{discoverable?, publicLinkEnabled?}` | `{visibility, publicUrl?}`. Turning `discoverable` off deletes the search-index entry before responding |
| GET | `/skills` | student | — | claimed skills, each with its evidence status |
| POST | `/skills` | student | `{skillId}` | `201`; `409` if already claimed; `400` if the skill is deprecated |
| DELETE | `/skills/:skillId` | student | — | `204` (unclaiming keeps evidence; status falls back to ASSESSED or higher, or the row disappears) |
| GET | `/dashboard` | student | — | `{counts by status, recentSubmissions[5], recentStatusChanges[5], challengeProgress}` |

## 5. Public profile — `/api/public`

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/profiles/:publicSlug` | public | Same shape as the employer candidate view, minus organization data; `404` unless `publicLinkEnabled` and the account is ACTIVE |

## 6. Skills — `/api/skills`

| Method | Path | Auth | Query | Response |
|---|---|---|---|---|
| GET | `/` | auth | `q` (prefix/alias), `kind`, `category`, `limit` | `[{id, name, slug, kind, category, assessable}]`, ACTIVE only |

## 7. Challenges & submissions (student)

### `/api/challenges`

| Method | Path | Auth | Query / Body | Response |
|---|---|---|---|---|
| GET | `/` | auth | `q, difficulty, skill (slug, repeatable), progress: solved\|attempted\|unattempted, cursor, limit` | `[{slug, title, difficulty, skills, myProgress: {attempted, solved}}]`, PUBLISHED only |
| GET | `/:slug` | auth | — | `{slug, title, statement, inputFormat, outputFormat, constraints, examples, difficulty, skills, limits, languages, myAttempts: n}`. **Never includes test cases beyond `examples`.** Archived challenges return `410 GONE` to students unless they have submissions on it (then read-only) |
| GET | `/:slug/submissions` | student | `cursor, limit` | my attempts on this challenge |

### `/api/submissions`

| Method | Path | Auth | Body / Query | Response |
|---|---|---|---|---|
| POST | `/` | student, verified | `{challengeId, language: "cpp17", sourceCode}` | `202 {id, state: "QUEUED", attempt: 1}`. Rate limited at 5/min and 100/day (S6). `409` if the challenge isn't PUBLISHED. `503` if execution is disabled |
| GET | `/` | student | `challengeId?, verdict?, cursor, limit` | `[{id, challenge:{slug,title,difficulty}, language, createdAt, state, verdict, testsPassed, testsTotal, score, maxCpuTimeMs, maxMemoryKb}]` |
| GET | `/:id` | student (owner) | — | as above + `sourceCode` + `evaluation: {verdict, testsPassed, testsTotal, score, compileOutput, publicTests: [...], hidden: {passed, total}, firstFailure: {visibility, verdict}}` |
| GET | `/:id/status` | student (owner) | — | `{state, verdict?, attempt}`: lightweight, for polling |
| POST | `/:id/retry` | student (owner), verified | — | `202`; allowed only when `state=INTERNAL_ERROR`; counts toward the rate limit |

Another student's submission returns `404`.

## 8. Evidence (student) — `/api/evidence/me`

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/` | student | `[{skill, claimed, status, metrics, isStale, coverageCapped, lastAssessedAt}]`, grouped by status in the UI |
| GET | `/skills/:skillId` | student | `{skill, status, claimed, rulesVersion, rule: {description, requirements:[{key, label, required, actual, met}]}, metrics, contributions: [{challenge, difficulty, attempts, passed, bestSubmissionId, bestVerdict, bestScore, firstPassedAt}], history: [{fromStatus, toStatus, trigger, at}], disclaimer}` |

## 9. Organizations — `/api/organizations`

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| POST | `/` | employer, verified, not already a member | `{name, website?, description?}` | `201 {org}` with status PENDING; the creator becomes OWNER (transaction) |
| GET | `/me` | employer | — | my organization + my role, or `null` |
| PATCH | `/:orgId` | owner | `{name?, website?, description?}` | org |
| GET | `/:orgId/members` | member (any status) | — | `[{userId, fullName?, email, role, joinedAt}]`. Emails of fellow members are visible within the organization |
| PATCH | `/:orgId/members/:userId` | owner | `{role}` | member; can't demote the last owner |
| DELETE | `/:orgId/members/:userId` | owner, or self | — | `204`; the last owner can't leave |
| GET | `/:orgId/invites` | owner | — | pending invites |
| POST | `/:orgId/invites` | owner, org ACTIVE | `{email, role}` | `201`; queues an invite email; `409` if a pending invite already exists |
| DELETE | `/:orgId/invites/:inviteId` | owner | — | `204` |

### `/api/invites`

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| GET | `/:token` | public | — | `{orgName, role, emailHint: "a***@x.com", expired}` |
| POST | `/accept` | employer, verified | `{token}` | `200 {org}`. The logged-in email must match the invite email; `409` if already in an organization (D1) |

## 10. Candidates (employer) — `/api/candidates`

All endpoints require `employer+org`: role EMPLOYER, verified email, a membership, and organization status ACTIVE. Otherwise `403 ORG_NOT_ACTIVE`.

### `GET /api/candidates`

| Param | Type | Meaning |
|---|---|---|
| `skills` | comma-separated skill IDs, ≤ 5 | each must meet `status` |
| `status` | `ASSESSED \| PARTIALLY_DEMONSTRATED \| DEMONSTRATED` (default `DEMONSTRATED`) | minimum status for **every** listed skill |
| `institution` | string ≤ 100 | normalized prefix match |
| `degree` | string ≤ 100 | normalized prefix match |
| `gradYearMin`, `gradYearMax` | int | |
| `minUniquePassed` | int 0–100 | total unique challenges passed |
| `passedDifficulty` | `MEDIUM \| HARD` | has ≥1 passed at this difficulty or harder |
| `assessedWithinDays` | 30 \| 90 \| 180 \| 365 | recency |
| `sort` | `demonstrated` (default) \| `recent` \| `uniquePassed` | |
| `cursor`, `limit` | | |

The query is built as one `find` on `candidateSearchIndex`:
- If `status=DEMONSTRATED`: `demonstratedSkillIds: {$all: skills}`.
- Otherwise: an `$all` of `$elemMatch: {skillId, statusRank: {$gte: rank}}` for each skill.
- Then the profile and recency filters, then keyset pagination on `(sortField, _id)`.

Response item:
```json
{ "studentId": "…", "fullName": "…", "headline": "…", "institution": "…", "graduationYear": 2027,
  "matchedSkills": [{ "skillId": "…", "name": "DSA", "status": "DEMONSTRATED", "uniquePassed": 7, "lastAssessedAt": "…" }],
  "totals": { "demonstratedCount": 3, "uniquePassed": 11, "passedByDifficulty": { "EASY": 5, "MEDIUM": 5, "HARD": 1 } },
  "lastAssessedAt": "…", "saved": true }
```

### Other candidate endpoints

| Method | Path | Response |
|---|---|---|
| GET | `/:studentId` | `{profile (no email, no location unless set public), education, links, claimedSkills, evidence: [{skill, status, metrics, isStale}], challengeSummary: {attempted, passed, byDifficulty}, disclaimer, saved, noteCount}`. `404` if not discoverable (live check) |
| GET | `/:studentId/skills/:skillId` | Like the student evidence detail, but `contributions` show `{challenge title, difficulty, passed, attempts, bestScore, firstPassedAt}`. **No submission IDs, no source code, no list of failed submissions** (P2, P4) |
| GET | `/compare?ids=a,b,c,d` | 2–4 IDs (D3); `{candidates:[…summary], skillMatrix: {skillIds:[…], rows: [{studentId, cells: [{status, uniquePassed}]}]}}`. Non-discoverable IDs are reported as `unavailable` (no profile data returned) |

## 11. Shortlist & notes — `/api/organizations/:orgId/...`

All `employer+org`, and `:orgId` must be the caller's organization.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/saved-candidates` | `cursor, limit` | `[{candidate summary, savedBy, savedAt}]`. Candidates who are no longer discoverable show as "No longer available" |
| PUT | `/saved-candidates/:studentId` | — | `204` (idempotent) |
| DELETE | `/saved-candidates/:studentId` | — | `204` |
| GET | `/candidates/:studentId/notes` | — | `[{id, body, author, createdAt, editedAt}]` |
| POST | `/candidates/:studentId/notes` | `{body}` | `201` |
| PATCH | `/candidates/:studentId/notes/:noteId` | `{body}` | author only |
| DELETE | `/candidates/:studentId/notes/:noteId` | — | author or owner |

## 12. Admin — `/api/admin` (all `admin`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/stats` | users by role, organizations by status, submissions (24h/7d), verdict distribution, queue depths, INTERNAL_ERROR rate |
| GET | `/users` | `q, role, status, cursor` |
| PATCH | `/users/:id/status` | `{status: ACTIVE\|SUSPENDED, reason}` (audited) |
| GET | `/organizations` | `status, cursor` |
| POST | `/organizations/:id/approve` | PENDING → ACTIVE; notifies the owner by email |
| POST | `/organizations/:id/suspend` | `{reason}` |
| GET / POST / PATCH | `/skills`, `/skills/:id` | taxonomy CRUD (PATCH `status: DEPRECATED` instead of DELETE) |
| GET / POST | `/challenges` | list (all statuses) / create DRAFT |
| GET / PATCH | `/challenges/:id` | full detail incl. reference solution / edit fields |
| PATCH | `/challenges/:id/tags` | `{skillIds, retroactive: boolean, reason}` (E6) |
| POST | `/challenges/:id/validate` | runs the reference solution against the current tests → sets `referenceValidatedAt` |
| POST | `/challenges/:id/publish` | requires validation on the current `testSetVersion` |
| POST | `/challenges/:id/archive` | |
| DELETE | `/challenges/:id` | DRAFT with no submissions only |
| GET / POST | `/challenges/:id/test-cases` | list (incl. hidden) / add |
| PATCH / DELETE | `/challenges/:id/test-cases/:tcId` | edit / remove (bumps `testSetVersion`, resets validation) |
| POST | `/challenges/:id/regrade` | `{scope: all\|latestPerStudent}`; queues low-priority evaluation jobs |
| GET | `/evaluations` | `state, verdict, challengeId, since, cursor`: monitor |
| GET | `/submissions/:id` | full detail including source code and infrastructure diagnostics (**audited**) |
| POST | `/submissions/:id/requeue` | new attempt; for INTERNAL_ERROR or stuck submissions |
| POST | `/evidence/backfill` | `{rulesVersion}` or `{skillId}` or `{challengeId}` |

## 13. System

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/api/health` | public | `{status: "ok"}` (liveness) |
| GET | `/api/health/ready` | public | checks MongoDB and Redis; `503` if either is down |
