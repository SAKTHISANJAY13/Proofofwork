# API Contracts — ProofWork

Base path: `/api`. All bodies are JSON. Request bodies, path parameters and query strings are validated with strict zod schemas (unknown keys are rejected) wherever an endpoint reads them.

**Implementation status:** §2, §3 (Phase 3), §4–§6 (Phase 4), §9 and §12.1 (Phase 5), §7.1 and §12.2 (Phase 6), §7.2 (Phase 7), §10 (Phases 9, 11, 12), §11 (Phase 12), §12.3 (Phase 9) and §12.4–§12.6 (Phase 13) describe the running API. The other sections are the approved plan for later phases.

## 1. Conventions

Every response under `/api`, errors included, sends `Cache-Control: no-store`.

While the API is configured with `EMAIL_DELIVERY=disabled`, every response under `/api` also sends `X-Email-Delivery: unavailable` (exposed to the browser by CORS). Statuses and bodies don't change, and the header is the same whatever the request, so it reveals nothing about an account. A client must then not claim that an email was sent. Email jobs are still queued, and wait.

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
| 409 | `ALREADY_CLAIMED`, `CLAIM_LIMIT`, `SKILL_INACTIVE` | skill claims (§4); `SKILL_INACTIVE` also when a retired topic is newly added to a challenge (§12.2) |
| 409 | `STALE_REVISION`, `NOT_PUBLISHABLE`, `TEST_LIMIT` | challenge management (§12.2) |
| 410 | `GONE` | an archived challenge (§7.1) |
| 404 | `NOT_CLAIMED` | removing a skill that isn't claimed |
| 409 | `ALREADY_MEMBER`, `INVITE_EXISTS`, `LAST_OWNER`, `ORG_FIELDS_LOCKED`, `STALE_REVIEW` | organizations (§9, §12.1); `LAST_OWNER` also from account deletion |
| 403 | `INVITE_EMAIL_MISMATCH` | accepting an invitation sent to another address |
| 503 | `SERVICE_UNAVAILABLE` | the email queue or Redis is down |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | state-changing request with a non-JSON body |
| 404 | `NOT_FOUND` | Also returned in place of 403 when merely confirming that something exists would leak information (e.g., a candidate who isn't discoverable) |
| 409 | `CONFLICT` | unique violation, invalid state transition |
| 409 | `CHALLENGE_UPDATED` | submitting a version that isn't the current one; `details: {currentVersion}` (§7.2) |
| 413 | `PAYLOAD_TOO_LARGE` | body > limit: 100 KB; 5 MB on `/api/admin/challenges`; 400 KB on `POST /api/submissions` (the larger ones are read only after authorization) |
| 429 | `RATE_LIMITED` | includes a `Retry-After` header |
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
| A8 | GET | `/me` | auth | — | `200 {user: {id, email, fullName, role, status, emailVerified}, profile: null, org: null}`. Both stay `null`: pages read `GET /students/me/profile` (P4-11) and `GET /organizations/me` (P5-13) | `401 TOKEN_EXPIRED` (client refreshes) · `401 UNAUTHENTICATED` · `403 ACCOUNT_SUSPENDED` |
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
| U1 | DELETE | `/me` | auth (not admin) | `{password, confirm: "DELETE"}` | `204`. Sessions revoked first, then a hard delete in one transaction (database-design §4). Cookies cleared, anonymous `pw_csrf` | `401 INVALID_CREDENTIALS` (wrong password; with `details: {reason: "PASSWORD_CHANGED"}` when the password was accepted and then changed or reset before the deletion committed: nothing is deleted) · `401 UNAUTHENTICATED` (no session or account, including when another deletion of it committed first) · `400 VALIDATION_ERROR` (confirmation missing or wrong) · `403 FORBIDDEN` (admin) · `409 LAST_OWNER` (the only owner of an organization with other members) · `429` (5/15 min) |

## 4. Student — `/api/students/me` (implemented in Phase 4)

**Access:** signed in **and** role `STUDENT` (employers and admins get `403 FORBIDDEN`). The student is always the session's user: **no route takes a user id**, and ids in a body are rejected. Unsafe methods need the CSRF header. Unverified students may use everything except the two actions marked *verified*.

| # | Method & path | Body | Success | Errors (besides `401`/`403`) |
|---|---|---|---|---|
| S1 | `GET /profile` | — | `200` own profile (§4.1). Reading never creates a profile document | — |
| S2 | `PATCH /profile` | any of `fullName, headline, bio, location, education, links` (§4.2) | `200` own profile | `400 VALIDATION_ERROR` (including an empty body) · `415` |
| S3 | `PATCH /visibility` | `{discoverable: boolean}` | `200` own profile | `400` · `403 EMAIL_NOT_VERIFIED` when turning **on** (*verified*). Turning off is always allowed |
| S4 | `POST /public-link` | — | `201 {urlPath: "/p#<token>", createdAt}`. Creates or **replaces** the link; the old one stops working | `403 EMAIL_NOT_VERIFIED` (*verified*) |
| S4b | `DELETE /public-link` | — | `204`. Revokes the link; safe to repeat | — |
| S5 | `GET /skills` | — | `200` array of claims (§4.3), ordered by category, then name | — |
| S6 | `POST /skills` | `{skillId}` (24-character hex) | `201` claim | `400` (bad id, or any other field such as a status) · `404 NOT_FOUND` (no such skill) · `409 SKILL_INACTIVE` · `409 CLAIM_LIMIT` (30) · `409 ALREADY_CLAIMED` |
| S7 | `DELETE /skills/:skillId` | — | `204` | `400` (bad id) · `404 NOT_CLAIMED` |

At the 30-claim limit, a repeat of an existing claim also answers `CLAIM_LIMIT` (the limit is checked first). A skill retired while a claim for it is in progress is refused with `SKILL_INACTIVE`; no claim is committed after a retirement. A write that could create data (S2, S3, S4, S6) and reaches the service after the account was deleted or suspended answers `401` and stores nothing.

**Student dashboard (Phase 10).** There is no dashboard endpoint. The page at `/student` reads S1, `GET /api/evidence/me` (§8) and `GET /api/submissions?limit=5`, each loading and failing on its own. All three take the student from the session.

### 4.1 Own profile (S1–S3 response)

```json
{ "data": {
  "fullName": "Ada Lovelace", "email": "ada@example.com", "emailVerified": true,
  "headline": "CS undergrad", "bio": "…", "location": "Chennai, India",
  "education": { "institution": "Anna University", "degree": "B.E.", "fieldOfStudy": "Computer Science", "graduationYear": 2027 },
  "links": { "github": "https://github.com/ada", "linkedin": null, "portfolio": null },
  "visibility": { "discoverable": false, "publicLink": { "active": true, "createdAt": "2026-11-27T10:00:00.000Z" } },
  "completion": { "percent": 80, "items": [ { "key": "headline", "label": "Add a headline", "done": true } ] },
  "updatedAt": "2026-11-27T10:00:00.000Z" } }
```

- Absent values are `null` (`education` is `null` when there is no entry). The public link's token is **never** returned here.
- **Completion (P4-12)** has five items worth 20 % each: `headline`; `education` (institution **and** degree **and** graduation year); `bio` (≥ 50 characters); `links` (at least one); `skills` (at least 3 claims, retired ones included). It measures profile completeness only. It is not a skill measure and never feeds evidence or ranking.

### 4.2 Profile validation (S2)

Only the keys sent are changed. `education` and `links` **replace the whole object**; `null` clears a field or object. Empty strings become `null`. Control and zero-width characters are removed from text; `bio` keeps newlines and tabs.

| Field | Rules |
|---|---|
| `fullName` | 2–100 characters, whitespace collapsed. Stored on `users.fullName` |
| `headline` | ≤ 120 |
| `bio` | ≤ 2000, plain text |
| `location` | ≤ 100. City and/or country only: letters, spaces and `. , ' ’ ( ) -`. **No digits**, so no street numbers or postal codes (P4-6) |
| `education` | `{institution ≤150, degree ≤100, fieldOfStudy ≤100, graduationYear}` with all four keys; year is an integer from 1990 to the current year + 8, or `null`. An entry with every field empty is stored as `null` |
| `links` | `{github, linkedin, portfolio}` with all three keys. All: `https` only, a public domain name (no IP address, `localhost` or single-label host), no embedded credentials, no whitespace, ≤ 200 characters. **GitHub:** host exactly `github.com` or `www.github.com`, no port, query or fragment, path `/<username>`; stored as `https://github.com/<username>`. **LinkedIn:** host exactly `linkedin.com` or `www.linkedin.com`, no port, path `/in/<handle>`; stored as `https://www.linkedin.com/in/<handle>`. **Portfolio:** any https URL passing the common rules (the server never fetches it) |

Errors use dotted paths, e.g. `details: [{ "path": "links.github", "message": "Use your GitHub profile URL, …" }]`.

### 4.3 Claim (S5, S6)

```json
{ "skill": { "id": "…", "name": "C++", "slug": "cpp", "description": "…", "category": "Languages",
             "kind": "LANGUAGE", "assessable": true, "active": true },
  "evidenceStatus": "CLAIMED", "claimedAt": "2026-11-27T10:00:00.000Z" }
```

- A claim is **self-declared**. `evidenceStatus` is derived by the server from stored evidence (evidence-rules §4). No request can set it.
- A skill that becomes inactive after being claimed stays listed with `active: false`. It can be removed but not claimed again.

## 5. Public profile — `/api/public` (implemented in Phase 4)

| # | Method & path | Auth | Request | Success |
|---|---|---|---|---|
| PB1 | `GET /profile` | none: **the link token is the credential** | header `X-Profile-Token: <token>` | `200` public profile |

**The token goes only in the header.** Never put it in a path or query string; neither is read.

```json
{ "data": {
  "fullName": "Ada Lovelace", "headline": "…", "bio": "…", "location": "Chennai, India",
  "education": { "institution": "…", "degree": "…", "fieldOfStudy": "…", "graduationYear": 2027 },
  "links": { "github": "https://github.com/ada", "linkedin": null, "portfolio": null },
  "claimedSkills": [ { "name": "C++", "category": "Languages", "evidenceStatus": "DEMONSTRATED" } ],
  "disclaimer": "Claimed skills are self-reported. Other labels come from automatic grading of coding challenges that is not proctored: ProofWork does not verify who wrote the code." } }
```

- **Exactly these fields.** Never: email, any id, visibility settings, timestamps, account status. `location` is present only when the student entered one. Retired skills the student claimed are included.
- **`404 NOT_FOUND`**, identical in every case: header missing or malformed, unknown token, revoked or replaced link, account suspended or deleted. Links don't expire on their own.
- **`429 RATE_LIMITED`**: 60 requests per minute per IP, counted in Redis across all API instances. If Redis is unavailable this limit **allows** requests (read-only route; the 256-bit token is what protects it). The client IP honours `TRUST_PROXY`.
- Every response, including `404` and `429`, sends `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`.
- Cross-origin calls are allowed only from `FRONTEND_URL`.

**Token lifecycle**
- **Generated** by S4: 32 random bytes, base64url (43 characters).
- **Stored** only as its SHA-256 hash (`studentProfiles.publicLink.tokenHash`). The raw token is returned once and can't be recovered.
- **Replaced** by calling S4 again; **revoked** by S4b or account deletion. Both take effect on the next request.
- **Shared** as `<frontend>/p#<token>`. The fragment never reaches the web server; the page moves the token into memory, clears the address bar and sends the header.
- **Logging:** the API logger redacts the `x-profile-token` header, and masks anything appended to the public route's URL. Proxies and log tools in front of the API must not record this header.

Discoverability (S3) and the public link are **independent**: turning one off leaves the other as it was. Discoverability controls employer search (§10).

## 6. Skills — `/api/skills` (implemented in Phase 4)

Any signed-in user, any role. Only **active** skills are returned.

| # | Method & path | Query | Success |
|---|---|---|---|
| K1 | `GET /` | `q` (≤ 50), `category`, `kind`, `limit` (1–50, default 20). Unknown parameters → `400` | `200 [skill]`, same shape as in §4.3 |
| K2 | `GET /categories` | — | `200 [{category, count}]`, in taxonomy order, only categories with active skills |

- `category`: `Languages`, `Algorithms & Data Structures`, `CS Fundamentals`, `Web Development`, `Databases`, `Tools`. `kind`: `LANGUAGE`, `UMBRELLA`, `TOPIC`, `CLAIM_ONLY`.
- **Search:** `q` is normalized (Unicode NFKC, case, whitespace) and treated as literal text. It matches the start of a skill name, the start of any word in a name, or the start of an alias. Ranked in that order, then by name.
- **Without `q`:** ordered by category (alphabetically), then name.
- `assessable` is `false` for `CLAIM_ONLY` skills. Lists are not cursor-paginated.

## 7. Challenges & submissions (student)

### 7.1 `/api/challenges` — any signed-in user (implemented in Phase 6)

Published challenges only. Read-only. Unverified accounts may read. Limit: 120 requests per minute per user (§9 of auth-design).

| # | Method & path | Input | Success | Errors (besides `400`/`401`/`403`/`429`) |
|---|---|---|---|---|
| CH1 | `GET /` | `q` (≤ 80, substring of the title), `difficulty`, `skill` (slug; repeat for up to 5: a challenge must have **all** of them), `cursor`, `limit` (1–50, default 20). Unknown parameters → `400` | `200 [{slug, title, difficulty, skills: [{slug, name}], publishedAt}]`, newest first; `meta: {nextCursor, limit}`. An unknown skill matches nothing | — |
| CH2 | `GET /:slug` | — | `200` challenge page (below), always the **current published version** | `404` unknown or never published · `410 GONE` archived |

```json
{ "slug": "sum-two", "title": "Sum Two Numbers", "version": 2,
  "statement": "…Markdown…", "inputFormat": "…", "outputFormat": "…", "constraints": "…",
  "examples": [{ "input": "1 2\n", "output": "3\n", "explanation": "…or null" }],
  "difficulty": "EASY", "skills": [{ "slug": "strings", "name": "Strings" }],
  "limits": { "timeLimitMs": 1000, "memoryLimitMb": 256 }, "languages": ["cpp17"],
  "publishedAt": "…" }
```

`examples` are the version's public test cases, in test order. Nothing else about test cases is returned: no hidden data, ids or counts; no reference solution, change note, draft or earlier version. `publishedAt` is the first publication.

Solved/attempted filters (`progress`), `myProgress` and `myAttempts` are deferred (P7-14). A student's attempts at one challenge are `GET /api/submissions?challenge=<slug>`. A student who submitted against a version can still read it after the challenge changed or was archived, through §7.2 (P7-10); this page stays `404`/`410`.

### 7.2 `/api/submissions` — students, own submissions only (implemented in Phases 7 and 8)

A `202` means the submission is stored, not judged. Judging happens later in the worker (submission-lifecycle §6); without a sandbox configured there, submissions stay `QUEUED`.

Every route: role `STUDENT` (`403` otherwise); responses are `Cache-Control: no-store`. A submission of another student answers exactly like one that doesn't exist: `404`. Employers and administrators have no access to submissions.

| # | Method & path | Also needs | Input | Success | Errors (besides `400`/`401`/`403`/`429`) |
|---|---|---|---|---|---|
| SU1 | `POST /` | *verified* | `{challenge, version, language, sourceCode, requestId}` | `202` summary | `404` no such published challenge · `410 GONE` archived · `409 CHALLENGE_UPDATED` · `409 CONFLICT` request id reused differently · `413` · `503` limits unavailable |
| SU2 | `GET /` | — | `challenge` (slug), `cursor`, `limit` (1–50, default 20). Unknown or repeated parameters → `400` | `200 [summary]`, newest first; `meta: {nextCursor, limit}` | — |
| SU3 | `GET /:id` | — | — | `200` summary + `sourceCode`, `sourceBytes`, `evaluation` (below, or `null`) | `404` |
| SU4 | `GET /:id/status` | — | — | `200 {id, state, verdict, testsPassed, testsTotal, attempt, retryId, canRetry, stateChangedAt}` | `404` |
| SU5 | `GET /:id/challenge` | — | — | `200` the challenge page (§7.1) **of the version submitted against**, plus `status` (`PUBLISHED`\|`ARCHIVED`) and `isCurrent` | `404` |
| SU6 | `POST /:id/retry` | *verified* | `{}` or no body | `202` summary of the **new** submission, or of the existing retry | `404` · `409 CONFLICT` unless `INTERNAL_ERROR` · `503` |

**Input (SU1), strict:**

| Field | Rule |
|---|---|
| `challenge` | challenge slug. No internal ids are accepted |
| `version` | the version number the student read (integer ≥ 1) |
| `language` | `cpp17`, and accepted by that version |
| `sourceCode` | text, not blank, ≤ **65,536 bytes of UTF-8**, well-formed Unicode, no control characters except tab, LF and CR. Stored exactly as sent |
| `requestId` | UUID (any case). Repeat it only to resend the same request |

```json
// POST /api/submissions
{ "challenge": "sum-two", "version": 2, "language": "cpp17",
  "sourceCode": "int main() {}\n", "requestId": "0b9e6a52-5a1e-4a8e-9c3e-2f3c1c0a9d11" }
```
```json
// 202, and one row of the history
{ "data": { "id": "665f…", "state": "QUEUED", "verdict": null, "testsPassed": null, "testsTotal": null,
  "attempt": 1, "retryOf": null, "retryId": null, "canRetry": false,
  "challenge": { "slug": "sum-two", "title": "Sum Two Numbers", "status": "PUBLISHED" },
  "version": 2, "language": "cpp17",
  "createdAt": "2026-11-29T10:00:00.000Z", "stateChangedAt": "2026-11-29T10:00:00.000Z" } }
```
```json
// 409
{ "error": { "code": "CHALLENGE_UPDATED", "message": "This challenge has been updated. Read the new version before submitting.",
  "details": { "currentVersion": 3 }, "requestId": "…" } }
```

- `challenge.title` is the title of the pinned version.
- `state`: `QUEUED`, `PROCESSING`, `COMPLETED` or `INTERNAL_ERROR` (submission-lifecycle §1).
- `verdict`, `testsPassed` and `testsTotal` are `null` unless `COMPLETED`. `verdict`: `ACCEPTED`, `WRONG_ANSWER`, `COMPILATION_ERROR`, `TIME_LIMIT_EXCEEDED`, `RUNTIME_ERROR` or `MEMORY_LIMIT_EXCEEDED`.
- Never returned: internal challenge, version, skill or test ids; claims, faults, leases, delivery data or failure reason; the score, worker, image or runtime; anything about a hidden test beyond the counts below. Source code appears in SU3 only; compiler messages, which can quote it, too.
- `410` and `409 CHALLENGE_UPDATED` are decided by the transaction's snapshot: a submission that overlaps an archive or a publish can still answer `202`, pinned to the version it named (submission-lifecycle §2).
- A request repeated with the same `requestId` and content answers `202` with the same submission, even if the challenge has changed since. Nothing is stored or delivered twice.
- **Limits:** SU1 and SU6 share **5 per minute and 100 per 24 hours** per student, counting refused and repeated requests; if Redis is down they answer `503`. Reads: 240 per minute per student, allowed if Redis is down.

**Evaluation (SU3, implemented in Phase 8):**

```json
{ "compiler": "GNU g++ 14.2.0 -std=c++17 -O2 -static",
  "evaluatedAt": "2026-11-30T10:00:04.000Z",
  "compileOutput": null,
  "firstFailure": { "visibility": "HIDDEN", "verdict": "WRONG_ANSWER" },
  "runtimeError": null,
  "cpuTimeMs": 10, "memoryKb": 3480,
  "publicTests": [ { "number": 1, "verdict": "ACCEPTED", "cpuTimeMs": 10, "memoryKb": 3480,
      "outputTooLarge": false, "output": "3\n", "outputTruncated": false } ],
  "hiddenTests": { "total": 2, "passed": 1 } }
```

- `publicTests` are in the order of the challenge's examples; `output` is at most 2 KB. After a compilation error their verdicts are `null`.
- Hidden tests appear only as `hiddenTests` (S5, P8-7).
- `cpuTimeMs` and `memoryKb` are the largest over **public** tests (`null` if none ran), and `runtimeError` (`{signal, exitCode}`) is given only when the first failure is public: a program chooses these, and on a hidden test they could carry its data out.
- `compileOutput`: compiler messages about the submitted file, at most 16 KB.

## 8. Evidence (student) — `/api/evidence/me` (implemented in Phase 9)

Role `STUDENT` (verified or not). Read only, `Cache-Control: no-store`, 120 requests a minute per user (allows if Redis is down). No parameter can set or filter a status.

| Method | Path | Response |
|---|---|---|
| GET | `/` | `{rulesVersion, calculation: {pending, delayed, calculatedAt}, disclaimer, totals, skills: [entry]}`: every skill that is claimed or has evidence |
| GET | `/skills/:slug` | an entry plus `{calculation, disclaimer, contributions: [{challenge: {title, slug, open}, difficulty, versionNumber, passed, verdict, attempts, submissionId, submittedAt, completedAt, firstPassedAt}]}`, newest first; `?cursor`, `?limit` (≤ 50); `meta: {limit, nextCursor}`. `404` for a skill with neither claim nor evidence |

**Entry:** `{skill, claimed, status, evidence: {assessed, passed, passedMediumOrHard, byDifficulty, lastAssessedAt, stale} | null, available, requirements: [{key: UNIQUE_PASSED|PASSED_MEDIUM_OR_HARD|AVAILABLE_CHALLENGES, required, actual, met}], rulesVersion}`. `requirements` is empty for claim-only skills.

**Totals** (Phase 10): `{claimed, assessed, demonstrated, passedChallenges}`. `claimed`: claimed skills (self-declared). `assessed`: skills with at least one eligible graded challenge, whatever their status, so partial and demonstrated ones are included. `demonstrated`: skills whose status is `DEMONSTRATED`. `passedChallenges`: different challenges passed according to the stored evidence; one that counts for several skills counts once. It follows the recalculation, so it is not a count of accepted submissions.

## 9. Organizations (implemented in Phase 5)

### 9.1 `/api/organizations` — role `EMPLOYER`

A `:orgId` that isn't the caller's organization answers `404`, whether or not it exists. A member without the needed role gets `403 FORBIDDEN`. Both are checked before the body is read, and again inside the transaction that makes a change.

| # | Method & path | Who | Body | Success | Errors (besides `400`/`401`/`403`) |
|---|---|---|---|---|---|
| O1 | `POST /` | *verified*, without an organization | `{name, website?, description?}` | `201 {role: "OWNER", organization}`, status `PENDING` | `403 EMAIL_NOT_VERIFIED` · `409 ALREADY_MEMBER` · `429` |
| O2 | `GET /me` | employer | — | `200 {organization, role}`, or `200` with `data: null` | — |
| O3 | `PATCH /:orgId` | owner | any of `name, website, description` | `200 {organization, role}` | `404` · `409 ORG_FIELDS_LOCKED` |
| O4 | `POST /:orgId/resubmit` | owner | `{}` | `200 {organization, role}`: `REJECTED` → `PENDING` | `404` · `409 CONFLICT` (not `REJECTED`) · `429` |
| O5 | `GET /:orgId/members` | any member, any status | — | `200 [{userId, fullName, email, role, joinedAt}]`, oldest first | `404` |
| O6 | `PATCH /:orgId/members/:userId` | owner; organization `ACTIVE` | `{role: OWNER\|RECRUITER}` | `200` member | `403 ORG_NOT_ACTIVE` · `404` · `409 LAST_OWNER` |
| O7 | `DELETE /:orgId/members/:userId` | owner, or the member themselves; **any status** | — | `204` | `404` · `409 LAST_OWNER` |
| O8 | `GET /:orgId/invites` | owner, any status | — | `200 [invite]`: pending and unexpired, newest first | `404` |
| O9 | `POST /:orgId/invites` | *verified* owner; organization `ACTIVE` | `{email, role}` | `201` invite | `403 ORG_NOT_ACTIVE` · `409 INVITE_EXISTS` / `ALREADY_MEMBER` (of **this** organization) · `429` · `503` |
| O10 | `DELETE /:orgId/invites/:inviteId` | owner, any status | — | `204` | `404` (also another organization's invitation) |

**Organization:** `{id, name, slug, website, description, status, reviewNote, createdAt}`. `status` is `PENDING | ACTIVE | REJECTED | SUSPENDED`; `reviewNote` is filled only while `REJECTED` or `SUSPENDED`.
**Invite:** `{id, email, role, status, expiresAt, createdAt}`. No token or hash ever leaves the server.

**Validation.** `name` 2–120 characters (control and invisible characters removed, whitespace collapsed). `website` an https address on a public domain, at most 200 characters, stored normalized. `description` at most 2000. `""` or `null` clears an optional field. Unknown fields (including `status` or `slug`) are rejected.

**What can be edited (P5-4, P5-10):**

| Field | `PENDING` / `REJECTED` | `ACTIVE` | `SUSPENDED` |
|---|---|---|---|
| name, website | yes | `409 ORG_FIELDS_LOCKED` | `409` |
| description | yes | yes | `409` |

Sending a locked field with its current value is not a change.

**Invitations.** At most one pending invitation per address in an organization; valid 7 days; single use. O9 answers the same way whether or not the address has an account, is a student, or belongs to another organization. If the email can't be queued, the invitation is revoked and the answer is `503`. There is no resend endpoint: a client resends with O10 then O9. Removing or demoting a member revokes the pending invitations they sent (P5-9).

### 9.2 `/api/invites`

| # | Method & path | Who | Body | Success | Errors |
|---|---|---|---|---|---|
| I1 | `POST /preview` | public (CSRF header needed) | `{token}` | `200 {organizationName, role, emailHint: "a***@x.com", expiresAt}`. Uses nothing up | `400 TOKEN_INVALID` · `429` |
| I2 | `POST /accept` | *verified* employer | `{token}` | `200 {organization, role}` | `400 TOKEN_INVALID` · `403 INVITE_EMAIL_MISMATCH` · `409 ALREADY_MEMBER` · `429` |

The token travels only in the body, never in a path or query (P5-5). `TOKEN_INVALID` is the one answer for an unknown, expired, revoked or used invitation, and for one whose organization isn't `ACTIVE` (P5-6). A refused accept leaves the invitation usable.

## 10. Candidates (employer) — `/api/candidates`

All endpoints require `employer+org`: role EMPLOYER, verified email, a membership, and organization status ACTIVE (otherwise `403`). Read only, `no-store`, 120 requests a minute per user.

**Only students who are discoverable and active are returned, checked on every request.**

### Implemented in Phases 9 and 11

`status=CLAIMED` is refused: a claim alone can't be searched for. Pages are keyed on passes in the first skill, so someone whose count changes between two pages can appear twice (the web app drops repeats) or be skipped.

| Method | Path | Input | Response |
|---|---|---|---|
| GET | `/` | `skill` (1–5 slugs, repeated), `status` (`ASSESSED`, `PARTIALLY_DEMONSTRATED`, default `DEMONSTRATED`: the minimum for **every** skill), `cursor`, `limit` (≤ 50) | `[{studentId, fullName, headline, institution, graduationYear, matchedSkills: [{name, slug, category, status, uniquePassed, lastAssessedAt}]}]`, most passes on the first skill first. `400` for no or an unknown skill |
| GET | `/:studentId` | — | `{studentId, fullName, headline, bio, location, education, links, skills: [{name, slug, category, claimed, status, available, requirements: [{key, required, actual, met}], evidence: {assessed, passed, passedMediumOrHard, passedByDifficulty, lastAssessedAt, stale} \| null}], disclaimer}`. `requirements` is what Demonstrated needs, as students see it (P11-2); `[]` for a claim-only skill. The `skill` object of `/:studentId/skills/:slug` has the same shape |
| GET | `/:studentId/skills/:slug` | `cursor`, `limit` | `{studentId, fullName, skill, challenges: [{title, difficulty, versionNumber, passedAt}]}`: **passed** challenges only |

- Never: email, submission or evaluation ids, source code, verdicts, attempts, scores, or which challenges weren't passed (A6, P2, P4).
- `404 NOT_FOUND` "This candidate is not available." is identical for hidden, suspended, unknown and non-student ids.

### Added in Phase 12

Results of `GET /` and `GET /:studentId` carry `saved: boolean`: whether the **caller's** organization has the candidate on its shortlist.

**No `/compare` endpoint** (P12-2, replacing the planned `GET /compare?ids=`): the comparison page requests `GET /:studentId` once for each of the 2–4 candidates (D3), so it has exactly the checks and fields of viewing them. Each counts toward the 120 a minute.

### Planned

Not scheduled (deferred from Phase 11, P11-1): name search, filters (`institution`, `degree`, graduation year, minimum passes, difficulty, recency) and sort options.

## 11. Shortlist & notes — `/api/organizations/:orgId/...` (implemented in Phase 12)

All `employer+org`, and `:orgId` must be the caller's organization (another one is `404`). One shortlist per organization, shared by its OWNERs and RECRUITERs. `no-store`; reads share the candidate limit, writes are limited to 60 a minute per user.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/saved-candidates` | `cursor`, `limit` (≤ 50) | Newest first: `[{studentId, available: true, savedAt, savedBy, noteCount, fullName, headline, institution, graduationYear, skills: [{name, slug, status}]}]`, `skills` being assessed or better. A candidate no longer discoverable is only `{studentId, available: false, savedAt}` |
| PUT | `/saved-candidates/:studentId` | — | `204`; repeating it changes nothing (the first `savedBy` and date stay) · `404` the candidate is not available |
| DELETE | `/saved-candidates/:studentId` | — | `204`, also if not saved. Notes are kept (P12-1) |
| GET | `/candidates/:studentId/notes` | — | Newest first: `[{id, body, author, mine, createdAt, editedAt, revision}]` |
| POST | `/candidates/:studentId/notes` | `{body}` | `201` · `409` at 50 notes |
| PATCH | `/candidates/:studentId/notes/:noteId` | `{body, revision}` | `200` · author only (`403`) · `409 STALE_REVISION` |
| DELETE | `/candidates/:studentId/notes/:noteId` | — | `204` · author or OWNER |

- Notes can be reached only while the candidate is saved **and** discoverable; otherwise `404`.
- `body` is plain text, 1–4000 characters after trimming; control characters are removed or refused as for other multi-line fields.
- `savedBy` and `author` are names of current members, otherwise `null`.
- Nothing here is returned by any student, public or discovery endpoint. Students aren't told they were saved.

The organization is the one in the URL. If the caller's membership changes while the request is being checked, it answers `404` rather than using either organization.

## 12. Admin — `/api/admin` (all `admin`)

### 12.1 Organization review — `/api/admin/organizations` (implemented in Phase 5)

| # | Method & path | Input | Success |
|---|---|---|---|
| AD1 | `GET /` | `status` (default `PENDING`), `q` (part of the name, Phase 13), `cursor`, `limit` (≤ 50) | `200` summaries `{id, name, slug, website, status, revision, submittedAt, createdAt}`, oldest submission first; `meta: {nextCursor, limit}` |
| AD2 | `GET /:id` | — | `200` detail: summary plus `{description, reviewNote, reviewedAt, owners: [{userId, fullName, email, emailVerified, joinedAt}], members: [{userId, fullName, email, role, accountStatus}], history: [{action, at, reason}]}` |
| AD3 | `POST /:id/approve` | `{revision}` | `PENDING` → `ACTIVE`; emails the owners |
| AD4 | `POST /:id/reject` | `{revision, reason}` | `PENDING` → `REJECTED`; emails the owners (the reason is shown in the app, not the email) |
| AD5 | `POST /:id/suspend` | `{reason}` | `ACTIVE` → `SUSPENDED` |
| AD6 | `POST /:id/reactivate` | `{}` | `SUSPENDED` → `ACTIVE` |

AD3–AD6 return the AD2 detail. Errors: `404`; `409 CONFLICT` from any other status; `409 STALE_REVIEW` when `revision` no longer matches (the name or website changed, or it was resubmitted, since the admin loaded it); `400` (`reason` is 1–500 characters). Admins never manage membership.

### 12.2 Challenge management — `/api/admin/challenges` (implemented in Phase 6)

Responses carry hidden test data and reference solutions, so they are sent with `Cache-Control: no-store`. Every write except C2 sends `revision`, the number last read; if the challenge changed since, the answer is `409 STALE_REVISION` and nothing changes.

| # | Method & path | Input | Success |
|---|---|---|---|
| C1 | `GET /` | `q, difficulty, skill` (as CH1), `status`, `cursor, limit` | `200 [summary]`, every status, newest first |
| C2 | `POST /` | `title`, `difficulty`; optional `slug`, `statement`, `inputFormat`, `outputFormat`, `constraints`, `topicIds`, `limits`, `languages`, `referenceSolution` | `201` detail: a new challenge with draft version 1 |
| C3 | `GET /:id` | — | `200` detail |
| C4 | `GET /:id/versions/:number` | — | `200` version |
| C5 | `GET /:id/versions/:number/tests/:testId` | — | `200 {id, visibility, input, expectedOutput, explanation}`, only for a test that version uses |
| C6 | `PATCH /:id/draft` | `revision` and any of C2's fields | `200` detail |
| C7 | `POST /:id/draft` | `{revision}` | `200` detail: a new draft copying the published version |
| C8 | `DELETE /:id/draft` | `{revision}` | `200` detail: the draft is discarded (not the only version) |
| C9 | `POST /:id/draft/tests` | `{revision, visibility, input, expectedOutput, explanation?}` | `201` detail plus `testCaseId` |
| C10 | `PUT /:id/draft/tests/:testId` | as C9 (the whole test) | `200` detail plus the **new** `testCaseId`; it keeps its position |
| C11 | `DELETE /:id/draft/tests/:testId` | `{revision}` | `200` detail |
| C12 | `PUT /:id/draft/test-order` | `{revision, testIds}`: exactly the draft's tests, in the new order | `200` detail |
| C13 | `POST /:id/publish` | `{revision, changeNote?}` | `200` detail |
| C14 | `POST /:id/archive` | `{revision}` | `200` detail |
| C15 | `DELETE /:id` | `{revision}` | `204`; only a never-published challenge |
| C16 | `POST /:id/versions/:number/validate` | `{}` (no revision: nothing about the challenge changes) | `202 {requested: true}`: the worker checks a published version later (Phase 8). `409 CONFLICT` for a draft · `503` if it can't be queued |

**Errors** (besides `400`/`401`/`403`): `404 NOT_FOUND` · `409 CONFLICT` (not allowed in this state; a taken address; changing the address or difficulty after publication) · `409 STALE_REVISION` · `409 NOT_PUBLISHABLE` with `details: [{path, message}]` · `409 SKILL_INACTIVE` · `409 TEST_LIMIT` · `413`.

**Summary:** `{id, slug, status, title, difficulty, skills, currentVersion, draftVersion, publishedAt, createdAt, updatedAt}`; title, difficulty and skills are those of the published version (of the draft while never published).

**Detail:** the summary plus `{revision, archivedAt, draft, current, versions: [{number, state, publishedAt, validatedAt, changeNote}], publishIssues, history: [{action, at, version, change}]}`. `draft` and `current` are versions or `null`; `publishIssues` is what blocks publishing the draft (`null` without one).

**Version:** `{number, state, title, statement, inputFormat, outputFormat, constraints, difficulty, skills, limits, languages, referenceSolution, tests, changeNote, publishedAt, validatedAt, validation}`, with `tests: [{id, order, visibility, inputBytes, outputBytes, inputPreview, outputPreview, explanation}]` (previews are the first 200 characters).

**`validation`** is the newest check of the reference solution, or `null`: `{status: PASSED|FAILED, reason: NO_REFERENCE_SOLUTION|COMPILATION_FAILED|TESTS_FAILED|null, compileOutput, tests: [{number, visibility, verdict, cpuTimeMs, memoryKb}], maxCpuTimeMs, maxMemoryKb, slow, compiler, finishedAt}`.

**Validation** (strict zod; unknown fields such as `status` or `skillIds` are rejected):

| Field | Rule |
|---|---|
| title | 3–120 characters, one line |
| slug | lowercase letters, digits, single hyphens, ≤ 80; made from the title if omitted |
| statement / other text sections | ≤ 20,000 / ≤ 5,000 characters; may be empty in a draft |
| topicIds | ≤ 5 distinct `TOPIC` skills; DSA is added by the server |
| limits | 100–5000 ms, 16–512 MB |
| referenceSolution | `{language: "cpp17", sourceCode ≤ 64 KB}` or `null` |
| input, expectedOutput | ≤ 1 MB each (≤ 16 KB if public); CRLF becomes LF; other control characters refused; not trimmed |
| explanation / changeNote | ≤ 2,000 (public tests only) / ≤ 500 characters |
| per version | ≤ 50 tests, ≤ 10 public, ≤ 20 MB of input, no two with the same input |

### 12.3 Evidence — `/api/admin/evidence` (implemented in Phase 9)

| # | Method & path | Input | Success |
|---|---|---|---|
| EV1 | `GET /` | — | `{rulesVersion, students: {total, pending, failing, outdatedRules}, oldestPendingAt, rebuild, requiredAvailable, availability: [{name, slug, available}]}`; no student is named |
| EV2 | `GET /challenges/:id/archive-impact` | — | `{requiredAvailable, skills: [name]}`: skills archiving would take below the requirement · `404` |
| EV3 | `POST /recalculate` | `{studentId?}`; nothing else | Only marks students as due; audited. With `studentId`: `202 {marked: 1}` at once · `404` a student with no results. Without it (Phase 13): `202 {rebuild}`, done by the worker · `409 CONFLICT` while one is unfinished |

`rebuild` is `null` or `{status: PENDING|RUNNING|COMPLETED, total, marked, failed, requestedAt, startedAt, completedAt}`: the latest full recalculation. Until Phase 13, EV3 without `studentId` marked everyone inside the request and answered `202 {marked}`.

### 12.4 Accounts — `/api/admin/users` (implemented in Phase 13)

All of 12.4–12.6: `Cache-Control: no-store`, strict input (unknown parameters are `400`), `401`/`403` for anyone but an administrator.

| # | Method & path | Input | Success |
|---|---|---|---|
| AU1 | `GET /` | `q` (≤ 100, part of a name or email), `role`, `status`, `cursor`, `limit` (≤ 50) | accounts `{id, fullName, email, role, status, emailVerified, createdAt, lastSignInAt}`, newest first; `meta: {nextCursor, limit}` |
| AU2 | `GET /:id` | — | the account plus `{organization: {id, name, status, role, otherActiveOwners} \| null, liveSessions, history: [audit entries about them, ≤ 20]}` · `404` |
| AU3 | `POST /:id/suspend` | `{reason}` (1–500) | the AU2 detail |
| AU4 | `POST /:id/reactivate` | `{}` | the AU2 detail |

AU3/AU4: `403` for any administrator account · `404` · `409 CONFLICT` if already in that status. 30/min per administrator, shared with EV3 (`503` if Redis is down). What suspension does: auth-design §5.1. No endpoint returns a password hash, token, session id, profile, submission, shortlist or note, and none changes a role. The API's request log masks the query of a user search.

### 12.5 Counts, skills and audit (implemented in Phase 13)

| Method & path | Input | Success |
|---|---|---|
| `GET /stats` | — | `{users: {ROLE: {ACTIVE, SUSPENDED}}, organizations: {STATUS: n}, challenges: {STATUS: n}}` |
| `GET /skills` | — | every skill, retired ones included, as `/api/skills` shows it plus `{retiredAt, aliases, claims, publishedChallenges, evidenceRows}`. Read only |
| `GET /audit-logs` | `action`, `targetType`, `targetId`, `cursor`, `limit` (≤ 50) | `{id, at, action, actor: {id, fullName} \| null, actorRole, target: {type, id} \| null, subject: {id, fullName} \| null, details}`, newest first |

`details` holds only `reason, reasonRedacted, revision, from, to, role, left, version, change, visibility, scope, marked, rulesVersion`. There is **no outcome field**: entries are written only by actions that committed, and refused or failed attempts are not recorded. There is no way to write, change or delete an entry.

### 12.6 Operations — `GET /api/admin/operations` (implemented in Phase 13)

`{checkedAt, api: {database, redis: "up"|"down"}, workers, queues, submissions, evidence, emailDelivery}`

| Part | Shape | What it does not show |
|---|---|---|
| `workers` | `[{roles, startedAt, at, sandbox, loops: {recovery, evidence}, capabilities?}]` from heartbeats under 45 s old; `sandbox` is `ready`, `unavailable`, `not-configured` or `null` (no execution role). `capabilities` holds `email`, `recovery`, `evidence`, `evaluation` for what that worker's roles do, each `starting`, `ok`, `failing` or `stopped` (deployment §5a) | that jobs succeed |
| `queues` | `{email, evaluation, validation: {waiting, active, delayed}}`; a delayed email job is waiting to be retried | failures: finished and failed jobs are removed |
| `emailDelivery` | `{days: 7, accepted, retried, failed, dropped}` (MongoDB counts, UTC days) | delivery to an inbox, or who any email was for |
| `submissions` | `{queued, oldestQueuedAt, processing, leaseExpired, internalErrors}` (MongoDB) | whether a backlog is a problem |
| `evidence` | `{pending, failing, rebuild}` | |

Any part that can't be read is `null`, never zero. No host, address, credential, socket, image or environment value is included.

### 12.7 Planned, not built

Skill editing (P13-2) · retroactive re-tag and regrade (E6), requeue, and an audited view of source code (P13-4).

## 13. System

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/api/health` | public | `{status: "ok"}` (liveness) |
| GET | `/api/health/ready` | public | checks MongoDB and Redis; `503` if either is down |

## 14. Skill guidance — `/api/insights/me` (implemented in Phase 14)

Role `STUDENT`, own data only: no id in any path, query or body. `Cache-Control: no-store`. Advisory: nothing here changes a status, result or ranking. Employers and administrators have no access.

| Method | Path | Body | Success | Notes |
|---|---|---|---|---|
| GET | `/api/insights/me` | — | `200` | Never calls the AI provider |
| POST | `/api/insights/me/analysis` | `{consent?: {version, adult: true}}` | `200`, same shape as GET | Verified email. Returns the stored analysis, without a call, if its input is unchanged |
| DELETE | `/api/insights/me/analysis` | — | `204` | Withdraws consent and deletes the analysis |

GET response:

```text
{ calculation,                         // as in §8
  skills: [{slug, name, group, status, claimed, active, assessed, passed, available,
            demonstratedReachable}],
  recommendations: [Challenge],        // chosen by fixed rules, at most 5
  ai: { state, consented,
        provider?, consentVersion?, blocked?,   // when AI is configured
        generatedAt?, analysis?: { summary, skillNotes: [{slug, name, note}],
                                   recommendations: [Challenge] } } }
Challenge = {slug, title, version, difficulty, skills: [{slug, name}],
             previouslyAttempted, reason, evidence}
```

- `group`: `DEMONSTRATED`, `PARTIAL`, `FAILED` (attempted, none passed), `NOT_ASSESSED` (unknown, not a weakness), `NOT_ASSESSABLE`. `status` is the evidence status of §8, or `null`.
- `ai.state`: `UNAVAILABLE` (not configured), `CONSENT_REQUIRED`, `NOT_GENERATED`, `CURRENT`, `OUTDATED`. `blocked`: `EVIDENCE_PENDING`, `NOTHING_TO_ANALYZE` or `null`.
- Challenges are published with a validated current version and not yet passed. A stored AI recommendation whose challenge was archived, re-versioned or passed is left out.
- `title`, `difficulty`, `skills` and `evidence` always come from the database. Only `summary`, `note` and an AI recommendation's `reason` are model text: plain text, to be rendered as such.

| Status | Code | When |
|---|---|---|
| 403 | `EMAIL_NOT_VERIFIED` | Generating without a verified email |
| 409 | `CONSENT_REQUIRED` | No consent to the current wording, or it was withdrawn during the call |
| 409 | `EVIDENCE_PENDING`, `NOTHING_TO_ANALYZE`, `GENERATION_IN_PROGRESS` | |
| 429 | `RATE_LIMITED` | auth-design §9 |
| 502 | `AI_INVALID_RESPONSE` | The answer failed validation, was refused or cut off. Nothing is stored |
| 503 | `AI_UNAVAILABLE` | Not configured, the provider failed, or the platform's daily cap is reached |

Provider error text is never passed through.

### 14.1 What is sent to the provider

Skill slugs, names, group, claimed flag, counts, available challenges and unmet requirements; up to 20 recent attempts and 12 candidate challenges (title, difficulty, skill slugs, passed, attempt count, opaque ref). **Never** name, email, profile text, ids, challenge statements, test data, source code, notes or anything about another person.

Database text is sent as JSON data under fixed instructions, with no tools. The answer is accepted whole or not at all: exact shape, only skills and refs that were sent, no duplicates, length limits, no links, markup or percentages. This can't prove a sentence is accurate; the server's facts beside it are what counts.
