# Database Design — ProofWork (MongoDB + Mongoose)

## 0. Conventions

- Every collection has `_id: ObjectId`, `createdAt` and `updatedAt` (Mongoose `timestamps`), unless stated otherwise.
- Reference fields are `ObjectId` values with `ref` set. Names end in `Id`, or `Ids` for arrays.
- Enums are defined once in `packages/shared/src/constants` and reused by zod validators.
- Strings are trimmed. Emails are lowercased. Free-text fields used for matching keep a normalized copy (`nameKey`, `aliasKeys`, `educationKeys`): Unicode NFKC, lowercase, whitespace collapsed (accents are kept). The function is `normalizeKey` in `@proofwork/shared/text`.
- **Ownership** says which module writes a collection. Other modules read only.
- MongoDB runs as a replica set, even a single node in development. That allows multi-document transactions where noted (e.g., creating an organization and its owner membership together).

**Implemented so far:** `users`, `sessions`, `refreshTokens`, `authTokens`, `auditLogs` (Phase 3); `skills`, `studentProfiles`, `studentSkills` (Phase 4); `organizations`, `organizationMembers`, `organizationInvites` (Phase 5); `challenges`, `challengeVersions`, `challengeTestCases` (Phase 6); `submissions` (Phase 7); `evaluations`, `challengeValidations` (Phase 8); `skillEvidence`, `evidenceStates` (Phase 9); `savedCandidates`, `candidateNotes` (Phase 12); `evidenceRebuilds` (Phase 13). §2.16 lists what is not built.

## 1. Entity overview

```mermaid
erDiagram
  users ||--o| studentProfiles : "STUDENT has"
  users ||--o{ sessions : has
  sessions ||--o{ refreshTokens : rotates
  users ||--o{ authTokens : has
  users ||--o| organizationMembers : "EMPLOYER is (max 1, D1)"
  organizations ||--o{ organizationMembers : has
  organizations ||--o{ organizationInvites : has
  skills ||--o{ studentSkills : claimed_in
  users ||--o{ studentSkills : claims
  skills }o--o{ challenges : tags
  challenges ||--o{ challengeVersions : has
  challengeVersions }o--o{ challengeTestCases : references
  challengeVersions ||--o{ submissions : "judged against"
  challengeVersions ||--o{ challengeValidations : "checked by (append-only)"
  users ||--o{ submissions : makes
  submissions ||--o{ evaluations : "graded by (append-only)"
  users ||--o{ skillEvidence : has
  users ||--o| evidenceStates : due
  skills ||--o{ skillEvidence : for
  organizations ||--o{ savedCandidates : shortlists
  organizations ||--o{ candidateNotes : writes
```

## 2. Collections

### 2.1 `users` (owner: auth, users)

| Field | Type | Notes |
|---|---|---|
| email | String, required | lowercased, trimmed, ≤ 254; **unique** |
| passwordHash | String, required | Argon2id encoded string; `select: false` |
| fullName | String, 2–100 | Display name and the **only** copy of it: student profiles read and write this field |
| role | enum `STUDENT \| EMPLOYER \| ADMIN` | `immutable`; no API route can change it |
| status | enum `ACTIVE \| SUSPENDED` | default `ACTIVE`. There is no `DELETED`: deletion is a hard delete (R5) |
| emailVerifiedAt | Date \| null | Gates submitting and searching (S3) |
| lastLoginAt | Date \| null | |
| passwordChangedAt | Date \| null | Set on change or reset (all sessions are revoked at the same time) |
| dataVersion | Number = 0 | Concurrency guard against account deletion and password changes (§2.6b). Never returned by the API |

Indexes: `{email: 1}` unique (implemented) · `{createdAt: -1, _id: -1}` and `{role: 1, status: 1, createdAt: -1}` (the admin user list and counts, Phase 13).

### 2.2 `sessions` (owner: auth): one per login

The `_id` is the `sid` claim in access tokens. Every authenticated request checks it, so revocation takes effect immediately (auth-design §5).

| Field | Type | Notes |
|---|---|---|
| userId | ObjectId → users | `immutable` |
| absoluteExpiresAt | Date | login + 30 days. **Immutable**: a Mongoose hook throws on any update that touches it (Q2) |
| revokedAt | Date \| null | |
| revokeReason | enum `LOGOUT \| PASSWORD_CHANGED \| PASSWORD_RESET \| REFRESH_REUSE \| ACCOUNT_DELETED \| SUSPENDED` \| null | |
| lastRefreshedAt | Date \| null | |
| userAgent (≤ 256), ip (≤ 64) | String | For a future "active sessions" view |

Indexes: `{userId: 1, revokedAt: 1}` · TTL `{absoluteExpiresAt: 1}, expireAfterSeconds: 0`.

### 2.2b `refreshTokens` (owner: auth): one per issued refresh token

| Field | Type | Notes |
|---|---|---|
| sessionId | ObjectId → sessions | |
| tokenHash | String | SHA-256 of the raw token; **unique**. The raw token is never stored |
| salt | String | Random; input to the deterministic successor derivation (auth-design §2.4) |
| generation | Number | 0 at login, +1 per rotation |
| expiresAt | Date | `min(issued + 7 days, session.absoluteExpiresAt)` |
| rotatedAt | Date \| null | Set atomically when exchanged. Reuse after the 10 s grace window revokes the session |
| replacedByHash | String \| null | Hash of the successor |

Indexes: `{tokenHash: 1}` unique · `{sessionId: 1}` · TTL `{expiresAt: 1}, expireAfterSeconds: 0`.

### 2.3 `authTokens` (owner: auth): single-use email tokens

| Field | Type | Notes |
|---|---|---|
| userId | ObjectId | |
| purpose | enum `VERIFY_EMAIL \| RESET_PASSWORD` | |
| tokenHash | String | SHA-256; the raw token appears only in the email; **unique** |
| expiresAt | Date | verify: 24h; reset: 30 min |
| usedAt | Date \| null | |

Indexes: `{tokenHash: 1}` unique · `{userId: 1, purpose: 1}` · TTL `{expiresAt: 1}`.

Issuing a new token of the same purpose invalidates older unused ones (`usedAt` is set on them).

### 2.4 `studentProfiles` (owner: students)

One per student, **created on first write** (profile save, turning discoverability on, creating a public link, or the first claim). Reading a profile never creates one.

| Field | Type | Notes |
|---|---|---|
| userId | ObjectId → users | required, `immutable`; **unique** |
| headline | String ≤ 120 \| null | |
| bio | String ≤ 2000 \| null | Plain text; rendered escaped |
| location | String ≤ 100 \| null | Optional; city and/or country only (P4-6) |
| education | `{institution, degree, fieldOfStudy, graduationYear}` \| null | One entry (P4-5). Model bounds on the year: 1990–2100; the API restricts it to 1990 … current year + 8 |
| educationKeys | `{institution, degree}` | Normalized copies, derived on save (R6). For Phase 11 filters |
| links | `{github, linkedin, portfolio}` | Each ≤ 200 or null; validated by the API (api-contracts §4.2) |
| visibility | `{discoverable: Boolean = false}` | Opt-in (P1) |
| claimedSkillsCount | Number = 0, min 0 | Number of the student's claims; maintained only by the claim transactions (§2.6a) |
| publicLink | `{tokenHash, createdAt}` \| null | SHA-256 of the public-link token (P4-8). `null` = no link. The raw token is never stored |

There is no `fullName` here (see `users`).

Indexes: `{userId: 1}` unique · `{'publicLink.tokenHash': 1}` unique, partial (only documents where it is a string).

### 2.5 `skills` (owner: skills)

The platform taxonomy (R1; list in evidence-rules §9). Loaded from the versioned file `backend/src/scripts/seed/skills.data.js` with `npm run seed:skills` (the admin pages show it read-only, P13-2).

| Field | Type | Notes |
|---|---|---|
| name | String 1–60 | |
| nameKey | String | Derived from `name`; **unique**, so names differing only in case or spacing can't coexist |
| slug | String `^[a-z0-9]+(-[a-z0-9]+)*$` | **unique**, `immutable` |
| description | String ≤ 300 | |
| category | enum | `Languages`, `Algorithms & Data Structures`, `CS Fundamentals`, `Web Development`, `Databases`, `Tools` |
| kind | enum `LANGUAGE \| UMBRELLA \| TOPIC \| CLAIM_ONLY` | `assessable` (derived) = not `CLAIM_ONLY` |
| aliases / aliasKeys | [String] | Search helpers, e.g. "DP"; keys derived on save |
| languageKey | String, optional | For `LANGUAGE` skills: maps a submission language (`cpp17`) to the skill (E3) |
| status | enum `ACTIVE \| INACTIVE` | P4-3 |
| claimVersion | Number = 0 | Concurrency guard against retirement, for claims and challenge publishing (§2.6a). Not a usage statistic (removals don't lower it); never returned by the API |

Indexes: `{slug: 1}` unique · `{nameKey: 1}` unique · `{status: 1, category: 1, nameKey: 1}` · `{aliasKeys: 1}` · `{languageKey: 1}` unique, partial.

**Seeding** validates the whole file first (no duplicate slug, name or alias across skills), then upserts by slug. It is safe to repeat and **never deletes**; skills in the database but missing from the file are only reported.

**Inactive skills** (`status: INACTIVE`) are retired, never deleted:
- left out of search and category counts, and can't be newly claimed, including by a claim in progress at the moment of retirement (§2.6a);
- existing claims (and, later, evidence) stay intact and readable, including on public profiles, and still count toward the student's 30.

### 2.6 `studentSkills` (owner: students): claims

A claim is **self-declared, not evidence**. It has no status field.

| Field | Type | Notes |
|---|---|---|
| studentId | ObjectId → users | `immutable` |
| skillId | ObjectId → skills | `immutable` |
| createdAt | Date | no `updatedAt` |

Indexes: `{studentId: 1, skillId: 1}` **unique** · `{studentId: 1, createdAt: -1}` · `{skillId: 1}`.

**Evidence status** is never stored on a claim or accepted from a client: it is derived on read (evidence-rules §4).

#### 2.6a Claim transactions and the counter

The limit is 30 claims per student (P4-9). Counting then inserting would race, so each operation is one transaction:

| Operation | Inside the transaction |
|---|---|
| Claim | user guard (§2.6b) → make sure the profile exists → `$inc claimedSkillsCount` **only if it is below 30**, otherwise abort (`CLAIM_LIMIT`) → insert the claim. A duplicate fails on the unique index and rolls back the increment too (`ALREADY_CLAIMED`). Last, the **skill guard**: `$inc claimVersion` on the skill **only if it is still `ACTIVE`**, otherwise abort and roll everything back (`SKILL_INACTIVE`) |
| Remove | delete the claim; if nothing was deleted, abort (`NOT_CLAIMED`) → decrement the counter |

Concurrent claims write the same profile document, so MongoDB retries the later ones against the committed count. Counter and records change together or not at all.

**Skill guard.** The active check made before the transaction can be out of date a moment later, and reading inside the transaction wouldn't help: it reads a snapshot. Writing to the skill document forces an order between a claim and a retirement:
- the retirement commits first → the claim's write conflicts, the retry finds no `ACTIVE` skill, and the claim is refused;
- the claim writes first → the retirement waits until the claim commits, so that claim predates it and stays.

Publishing a challenge uses the same guard (`lib/skillGuard.js`) for each tagged skill. So no claim or publication commits after its skill's retirement. Anything that retires a skill must do so by writing the skill document (the seed script does; so must any future admin tool). The write doesn't change `updatedAt`.

**Cost:** simultaneous claims of the *same* skill commit one at a time. Measured locally: 200 at once took about 1.2 s (about 0.07 s without the guard). The guard is the last step, so the document is held briefly.

**Reconciliation.** `npm run db:reconcile-claims` recomputes every counter from the claim records and creates a missing profile for orphaned claims. It is idempotent and never changes claims.
- Needed only for a database holding profiles written before the counter existed (a profile without the field refuses new claims until reconciled), or after manual data edits.
- Run it **while the API is stopped or idle**: it reads the counts first and writes afterwards, so claims made during the run could leave a counter wrong.

#### 2.6b User guard (`users.dataVersion`)

A request that passed authentication could still be writing while the account is being deleted. So every transaction that can **create or overwrite** a user's data first increments `users.dataVersion` (`lib/userGuard.js`). It therefore write-conflicts with the deletion of that same document: whichever transaction commits second retries, sees the result, and a deleted account gets nothing written. Removing a claim and revoking a link don't need the guard: they cannot create data.

| Where | Guard |
|---|---|
| Profile update, visibility, public link, claim; organization creation; invitation accept and create (the sender); resend verification | `guardActiveUser`: the account must be `ACTIVE`, otherwise `401` |
| Sign-in, password change | `lockUser`, matching `ACTIVE` **and the `passwordChangedAt` that was verified**, so no session can follow a deletion or a password change |
| Forgot password; re-registering an unverified address | `lockUser`; if the account has gone, nothing is sent (forgot password) or registration creates a new account |
| Invitation create (the **invited** address) | `guardAccountByEmail`: writes that account if there is one, so a deletion running at the same time conflicts and erases the invitation too |
| Account deletion (the session revocation) | `lockUser`, matching the verified `passwordChangedAt`; the final delete matches it too, so a password change, reset or another deletion committing first refuses this one (R7 and P5-17, auth-design §7.1–7.2) |

Operations that only change existing records (verify email, reset password, refresh, sign-out) conflict with the deletion on those records themselves.

After a deletion commits, its address is free: it can be registered or invited like any other. No list of deleted addresses is kept.

### 2.7 `organizations` (owner: organizations)

| Field | Type | Notes |
|---|---|---|
| name | String (2–120) | Not unique |
| slug | String | **unique**, never changes (from the first name, with a random suffix on collision) |
| website | String (https URL, ≤200) \| null | |
| description | String (≤2000) \| null | |
| status | enum `PENDING \| ACTIVE \| REJECTED \| SUSPENDED` | default `PENDING` (P3, P5-1) |
| revision | Number | +1 on a name or website change and on resubmission; approve and reject must match it (P5-11) |
| membershipVersion | Number | Organization guard (§2.9a); never returned |
| createdBy | ObjectId → users \| null | Cleared when that account is deleted |
| submittedAt | Date | Orders the review queue |
| reviewedBy, reviewedAt, reviewNote | | The latest decision; the note (≤500) is the rejection or suspension reason |

Indexes: `{slug: 1}` unique · `{status: 1, submittedAt: 1, _id: 1}`.

### 2.8 `organizationMembers` (owner: organizations)

| Field | Type | Notes |
|---|---|---|
| orgId | ObjectId → organizations | immutable |
| userId | ObjectId → users (role EMPLOYER) | immutable |
| role | enum `OWNER \| RECRUITER` | `createdAt` is when they joined |

Indexes: **`{userId: 1}` unique** (D1: one organization per employer) · `{orgId: 1, userId: 1}` unique · `{orgId: 1, role: 1}`.

An organization always keeps at least one OWNER: the last owner cannot leave, be removed or be demoted.

### 2.9 `organizationInvites` (owner: organizations)

| Field | Type | Notes |
|---|---|---|
| orgId | ObjectId | immutable |
| email | String (lowercased) | immutable |
| role | enum `OWNER \| RECRUITER` | |
| tokenHash | String | **unique**, immutable; the raw token is never stored |
| invitedBy | ObjectId \| null | Cleared when that account is deleted |
| status | enum `PENDING \| ACCEPTED \| REVOKED \| EXPIRED` | Leaves `PENDING` once. `EXPIRED` is set when a newer invitation replaces an expired one; expiry itself is always checked by date |
| expiresAt | Date | 7 days, immutable |
| acceptedAt, acceptedBy, revokedAt | | |

Indexes: `{tokenHash: 1}` unique · `{orgId: 1, email: 1}` unique **where `status = PENDING`** · `{orgId: 1, status: 1, createdAt: -1}` · `{email: 1}` · TTL on `expiresAt` + 30 days. `createdAt` only (no `updatedAt`).

#### 2.9a Organization guard (`organizations.membershipVersion`)

Two owners could each remove the other: each transaction would count two owners in its own snapshot, delete a different document, and both would commit, leaving none (write skew). So every transaction that changes an organization's details, status, members or invitations **writes the organization document first** (`guardOrg`). The later transaction conflicts, retries and sees the other's result. It then re-checks the caller's role, makes the change, and confirms an owner remains. Changes within one organization therefore commit one at a time.

### 2.10 `challenges` (owner: challenges; written by admins and the content loader)

A challenge's identity, lifecycle and what lists show. The content lives in `challengeVersions`. **No user ids are stored**: who did what is in the audit log.

| Field | Type | Notes |
|---|---|---|
| slug | String ≤ 80 | **unique**; the address students use. Fixed once published (P6-7) |
| status | enum `DRAFT \| PUBLISHED \| ARCHIVED` | `DRAFT` = never published. A published challenge stays `PUBLISHED` while a newer version is drafted |
| revision | Number ≥ 1 | Concurrency guard: see below. Returned to admins only |
| currentVersionId | ObjectId → challengeVersions \| null | The published version students see |
| draftVersionId | ObjectId → challengeVersions \| null | The version being written, if any |
| latestVersionNumber | Number ≥ 1 | The highest number that exists (the draft's while there is one). Numbers are contiguous |
| listing | `{title, titleKey, difficulty, skillIds}` | Mirrors the **published** version, or the draft only while never published. So lists and search read one collection and unpublished changes never appear. `titleKey` is the normalized title |
| publishedAt | Date \| null | First publication. Orders the student list |
| archivedAt | Date \| null | |

Indexes: `{slug: 1}` unique · `{status: 1, publishedAt: -1, _id: -1}` · `{status: 1, 'listing.difficulty': 1, publishedAt: -1, _id: -1}` · `{status: 1, 'listing.skillIds': 1, publishedAt: -1, _id: -1}` · `{createdAt: -1, _id: -1}` (admin list).

Title search is a substring match on `listing.titleKey`, filtered within the status index (P6-12). Later phases add `retroTag` for retroactive re-tagging (E6, Phase 13) and display-only `stats` (Phase 7).

```text
create ─> DRAFT (v1 draft) ──publish──> PUBLISHED (current v1)
                                          │  new draft (copy of v1) ─ edit ─ publish ─> current v2, v1 kept
                                          └─ archive (no draft) ──> ARCHIVED (all versions kept)
never published ──delete──> gone
```

**Challenge guard.** Every admin write sends the `revision` it saw. Its transaction **bumps the revision first, only if it still matches** (`guardChallenge`), otherwise `409 STALE_REVISION`. Writing the challenge document also makes concurrent changes conflict, so edit, test changes, publish, new version, discard, archive and delete never interleave or silently overwrite each other. All writes to these three collections go through one module (`modules/challenges/challengeStore.js`).

### 2.10a `challengeVersions` (owner: challenges)

The content of a challenge at one version. Edited while `DRAFT`; **frozen once `PUBLISHED`**.

| Field | Type | Notes |
|---|---|---|
| challengeId | ObjectId → challenges | `immutable` |
| number | Number ≥ 1 | `immutable` |
| state | enum `DRAFT \| PUBLISHED` | |
| title | String 3–120 | |
| statement | String ≤ 20,000 (Markdown) | |
| inputFormat, outputFormat, constraints | String ≤ 5,000 (Markdown) | |
| difficulty | enum `EASY \| MEDIUM \| HARD` | The same in every published version (P6-7) |
| skillIds | [ObjectId → skills] | The 0–5 chosen topics, then Data Structures & Algorithms, added by the server (P6-8). No language skills (E3) |
| limits | `{timeLimitMs, memoryLimitMb}` | 100–5000 ms (default 1000), 16–512 MB (default 256); enforced per test (execution-security §3) |
| languages | [enum] | `['cpp17']` |
| tests | [`{testCaseId, visibility, inputHash, inputBytes, outputBytes}`] | **Array order is test order.** `inputHash` refuses a second test with the same input |
| referenceSolution | `{language, sourceCode ≤ 64 KB}` \| null | Admin-only; `select: false`. Run only in the sandbox, to validate the version |
| changeNote | String ≤ 500 \| null | For administrators. The content loader marks its versions here |
| publishedAt | Date \| null | |
| validatedAt | Date \| null | When the reference solution first passed every test (P8-6). Until then submissions wait |

Indexes: `{challengeId: 1, number: 1}` unique · `{challengeId: 1}` unique **where `state = DRAFT`** (one draft per challenge).

**Immutability.** Model hooks reject any update or delete whose filter isn't limited to `state: DRAFT`, and any re-save of a loaded document. Direct database edits are outside this protection. **One exception (P8-6):** `updateOne`, without upsert, on a published version that has no `validatedAt`, setting exactly that field (`recordValidation` in `@proofwork/shared/validation`).

**Publish checklist:** all four text sections written; at least one topic; every tag `ACTIVE`, including DSA; at least one public and one hidden test; limits in range; a language. Publishing then writes each tagged skill **only while it is `ACTIVE`** (the skill guard, §2.6a), so no version is published after one of its skills was retired. A topic retired after tagging may stay in a draft, but blocks publishing; a retired topic can't be newly added.

A new draft copies the published version, including its test references: **no test data is duplicated**.

### 2.11 `challengeTestCases` (owner: challenges)

A separate collection, so that **no challenge query can ever project hidden data**.

| Field | Type | Notes |
|---|---|---|
| challengeId | ObjectId → challenges | |
| visibility | enum `PUBLIC \| HIDDEN` | `PUBLIC` cases are the examples students see (P6-6) |
| input, expectedOutput | String ≤ 1 MB each | `select: false`: a query must ask for them by name. May be empty |
| explanation | String ≤ 2,000 \| null | Public cases only |
| createdAt | Date | no `updatedAt` |

Index: `{challengeId: 1}`.

**A record is never updated** (model hooks refuse). Editing a test inserts a new record and repoints the draft, so published versions keep exactly what they had; unchanged tests are shared between versions. A record is deleted only when no version refers to it (a draft change, a discarded draft, or a deleted never-published challenge).

Limits enforced in the service: ≤ 50 tests per version, ≤ 10 public; public fields ≤ 16 KB; ≤ 20 MB of input per version. Line endings are stored as `\n`; other control characters are refused; nothing is trimmed.

Only admin routes, the content loader and the execution worker (`evaluation/testData.js`, for grading and validation) read hidden cases. Everyone else gets test data from **one function** (`publicExamples.js`), which filters for public cases twice: by the version's references and in the query.

### 2.12 `submissions` (owner: submissions; processing fields also written by the worker) — Phase 7

Model: `packages/shared/src/models/Submission.js`. Lifecycle: [submission-lifecycle.md](submission-lifecycle.md).

**Never change** after creation:

| Field | Type | Notes |
|---|---|---|
| studentId | ObjectId → users | |
| challengeId | ObjectId → challenges | |
| challengeSlug | String | Fixed once published (P6-7); used by the history filter |
| challengeSnapshot | `{challengeVersionId, versionNumber, difficulty, skillIds, limits: {timeLimitMs, memoryLimitMb}}` | Taken at submit time (ADR-5). The submission will be judged against that version's tests, whatever is published later (P6-11) |
| language | enum `cpp17` | |
| sourceCode | String | 1 byte to 64 KB of UTF-8, stored exactly as sent; `select: false`. Validation messages never quote it |
| sourceHash | String | SHA-256; compares repeated requests, and supports later similarity analysis |
| sourceBytes | Number | |
| requestId | String | UUID from the client (P7-17); generated by the server for a retry |
| retryOf | ObjectId → submissions \| null | The submission this one retries |
| attempt | Number | 1, or the retried submission's + 1 |
| createdAt | Date | From the service clock |

**Processing** fields, changed only by the conditional updates in `@proofwork/shared/submissions`:

| Field | Type | Notes |
|---|---|---|
| state | enum `QUEUED \| PROCESSING \| COMPLETED \| INTERNAL_ERROR` | |
| claims | Number 0–10 | Only ever `+1` |
| faults | Number 0–3 | Only ever `+1` (P8-5) |
| lease | `{token, workerId, expiresAt}` \| null | Set while `PROCESSING` |
| dispatch | `{nextAttemptAt, deliveries, lastDeliveredAt}` | The outbox (P7-3). `nextAttemptAt` is null once final |
| failure | `{reason: CLAIMS_EXHAUSTED \| EVALUATION_FAULTS, at}` \| null | |
| verdict | enum, or null | Set once, by settling, with `COMPLETED` |
| evaluationId | ObjectId → evaluations \| null | Set with the verdict |
| stateChangedAt | Date | |

Indexes:
- `{studentId: 1, createdAt: -1, _id: -1}`: history (cursor)
- `{studentId: 1, challengeSlug: 1, createdAt: -1, _id: -1}`: history of one challenge
- `{studentId: 1, requestId: 1}` **unique**: one submission per request
- `{retryOf: 1}` **unique**, only where set: one retry per submission
- `{state: 1, 'dispatch.nextAttemptAt': 1}`: sweep, what is due
- `{state: 1, 'lease.expiresAt': 1}`: sweep, expired leases

Immutability is enforced in three places:
- Model hooks allow updates to the processing fields only (`$set` and `$inc`), require a state change to filter by the current state, allow `claims` and `faults` only `+1`, allow `verdict`, `evaluationId` and `COMPLETED` only in a settling update (from `PROCESSING`, naming the lease token), and refuse upserts, replacements, pipeline updates, `save()` on an existing document and creation in any state but `QUEUED`. `bulkWrite`, `insertMany` and the raw driver skip hooks; nothing uses them here.
- No API endpoint updates what was sent, or deletes a submission.
- Tests assert the guards.

Regrade and evidence will add indexes (for example by `challengeId`) when they are built.

### 2.13 `evaluations` (owner: execution worker): append-only — Phase 8

Model: `packages/shared/src/models/Evaluation.js`. Written only by `settleSubmission`, in one transaction with the submission's `COMPLETED` state, conditional on the lease token. Model hooks refuse every update; deleting is possible for account deletion.

| Field | Type | Notes |
|---|---|---|
| submissionId | ObjectId → submissions | |
| studentId, challengeId | ObjectId | Copied from the submission for evidence queries |
| challengeVersionId, versionNumber | ObjectId, Number | The version used: always the one submitted against |
| claim | Number | The claim that produced it |
| reason | enum `INITIAL \| RETRY` | `REGRADE` arrives in Phase 13 |
| verdict | enum `ACCEPTED \| WRONG_ANSWER \| COMPILATION_ERROR \| TIME_LIMIT_EXCEEDED \| RUNTIME_ERROR \| MEMORY_LIMIT_EXCEEDED` | A platform failure has no record (P8-8), so every evaluation counts |
| testsPassed, testsTotal | Number | |
| score | Number 0–100 | `floor(100 × passed / total)`; informational only (E4) |
| maxCpuTimeMs, maxWallTimeMs, maxMemoryKb | Number \| null | Over all tests. Students see maxima over public tests only |
| compileOutput | String \| null | ≤ 16 KB, filtered to the submitted file |
| runtimeError | `{signal, exitCode}` \| null | Only when the first failing test is public |
| firstFailure | `{visibility, verdict}` \| null | No index or details for hidden failures (S5) |
| tests | [`{testCaseId, visibility, verdict, cpuTimeMs, wallTimeMs, memoryKb, note, outputPreview, outputTruncated}`] | In the version's order. `outputPreview` (≤ 2 KB) **for public tests only** (the model refuses it otherwise). `note: OUTPUT_LIMIT` |
| engine | `{evaluatorVersion, comparison, compiler, imageId, runtime, workerId}` | How it was produced; never sent to students except `compiler` |
| startedAt, finishedAt | Date | No `createdAt` / `updatedAt` |

It holds no source code, test data or reference solution.

Indexes: `{submissionId: 1, claim: 1}` **unique** · `{studentId: 1, challengeId: 1}`.

### 2.13a `challengeValidations` (owner: execution worker): append-only — Phase 8

One check of a published version's reference solution (P8-6). Written by `recordValidation`.

| Field | Type | Notes |
|---|---|---|
| challengeId, challengeVersionId, versionNumber | ObjectId, ObjectId, Number | |
| status | enum `PASSED \| FAILED` | |
| reason | enum `NO_REFERENCE_SOLUTION \| COMPILATION_FAILED \| TESTS_FAILED` \| null | |
| tests | [`{visibility, verdict, cpuTimeMs, wallTimeMs, memoryKb}`] | In test order |
| maxCpuTimeMs, maxMemoryKb | Number \| null | |
| slow | Boolean | A test used more than half the time limit |
| compileOutput | String \| null | ≤ 16 KB. Can quote the solution: administrators only |
| imageId, runtime, compiler | String | |
| finishedAt | Date | |

It holds no user id and no test data, so account deletion has no step for it.

Index: `{challengeVersionId: 1, finishedAt: -1}`.

### 2.14 `skillEvidence` (owner: evidence): read model — Phase 9

One per (student, skill) with at least one eligible assessment (evidence-rules §1). Stores facts, never a status or a claim.

| Field | Notes |
|---|---|
| studentId, skillId, rulesVersion | |
| uniqueAssessed, uniquePassed, passedMediumOrHard, byDifficulty | counts of unique challenges |
| level | 1 assessed · 2 passed · 3 pass counts met |
| lastAssessedAt, countsMetAt, computedAt | |
| contributions[] | one per challenge: challengeId, challengeVersionId, versionNumber, difficulty, passed, verdict, attempts, submissionId, evaluationId, submittedAt, completedAt, firstPassedAt. Bounded by the number of challenges |

Indexes: `{studentId, skillId}` **unique** (one row per skill; a student's rows) · `{skillId, uniquePassed: -1, studentId, level}` (discovery: filter by skill and level, already in the result order).

### 2.15 `evidenceStates` (owner: evidence): what is due — Phase 9

One per student with a stored result: `studentId` (unique), `revision`, `appliedRevision`, `dueAt` (null when up to date), `rulesVersion`, `calculatedAt`, `failures`, `lastError {name, code, at}`. Partial index on `dueAt`. It is also the document that recalculation, new results and account deletion all write, so they serialize.

### 2.15a `evidenceRebuilds` (owner: evidence): a full recalculation — Phase 13

`status` (`PENDING`, `RUNNING`, `COMPLETED`), `open` (present only while unfinished), `cursor` (the last student marked; null before the first and once finished), `total`, `marked`, `failed`, `requestedAt`, `startedAt`, `completedAt`. Indexes: `{open: 1}` unique where `open` is true (one unfinished at a time) · `{requestedAt: -1}`. The cursor is the only user id; account deletion resets a rebuild standing at that account.

The worker also needs `submissions {state, studentId}` (walking students) and the operations page `submissions {state, createdAt}` (oldest queued).

### 2.16 Not built: status history and `candidateSearchIndex`

Discovery reads `skillEvidence` and checks `studentProfiles.visibility` and `users.status` live (A3). A history (not built; deferred in Phase 10) or a search index (Phase 11) is added only when needed.

### 2.17 `savedCandidates` (owner: candidates)

| Field | Type | Notes |
|---|---|---|
| orgId, studentId | ObjectId | immutable |
| savedBy | ObjectId → users \| null | cleared when that member deletes their account |
| createdAt | Date | no `updatedAt` |

Indexes: `{orgId: 1, studentId: 1}` unique · `{orgId: 1, createdAt: -1, _id: -1}` (the list) · `{studentId: 1}` (account deletion).

One shortlist per organization. Nothing about the student is copied: who may be shown is checked on every read.

### 2.18 `candidateNotes` (owner: candidates)

| Field | Type | Notes |
|---|---|---|
| orgId, studentId | ObjectId | immutable |
| authorId | ObjectId → users \| null | cleared when the author deletes their account |
| body | String ≤ 4000 | plain text |
| revision | Number | an edit names the revision it read (P12-3) |
| createdAt, editedAt | Date | |

Indexes: `{orgId: 1, studentId: 1, createdAt: -1}` · `{studentId: 1}` (account deletion).

Notes are editable by their author and deletable by the author or an OWNER, at most 50 per candidate per organization. Removing a candidate from the shortlist keeps them, unreachable until the candidate is saved again (P12-1).

Every shortlist and note write runs in a transaction that calls `guardOrg`, re-checks membership and organization status, guards the acting user and, for saves and notes, locks the student's account. So none can be committed past a member's removal or either person's account deletion.

### 2.19 `auditLogs` (owner: admin)

| Field | Type | Notes |
|---|---|---|
| action | enum | `ACCOUNT_DELETED`, `ADMIN_CREATED` (Phase 3); `ORG_CREATED`, `ORG_RESUBMITTED`, `ORG_APPROVED`, `ORG_REJECTED`, `ORG_SUSPENDED`, `ORG_REACTIVATED`, `ORG_MEMBER_JOINED`, `ORG_MEMBER_ROLE_CHANGED`, `ORG_MEMBER_REMOVED`, `ORG_DELETED` (Phase 5); `CHALLENGE_CREATED`, `CHALLENGE_VERSION_CREATED`, `CHALLENGE_DRAFT_DISCARDED`, `CHALLENGE_TESTS_CHANGED`, `CHALLENGE_PUBLISHED`, `CHALLENGE_ARCHIVED`, `CHALLENGE_DELETED` (Phase 6); `CHALLENGE_VALIDATION_REQUESTED` (Phase 8); `EVIDENCE_RECALCULATION_REQUESTED` (Phase 9); `USER_SUSPENDED`, `USER_REACTIVATED` (Phase 13) |
| role | String | The actor's platform role |
| actorId | ObjectId → users | Who did it (organization and challenge events). Absent for the content loader, whose `role` is `SYSTEM` |
| targetType, targetId | `ORGANIZATION` \| `CHALLENGE` \| `STUDENT` \| `USER`, ObjectId | What it was done to |
| subjectId | ObjectId → users | The member affected (join, role change, removal) |
| details | Object | Review events `{revision, reason?}` (`reasonRedacted` after redaction); role change `{from, to}`; join `{role}`; removal `{left}`; challenge events `{version, change?, testCaseId?, replacedId?, visibility?}`, never challenge text or test data |
| at | Date | There are no `createdAt` / `updatedAt` fields |

Indexes: `{action: 1, at: -1}` · `{targetType: 1, targetId: 1, at: -1}` · `{actorId: 1, at: -1}` · `{at: -1, _id: -1}` and `{subjectId: 1, at: -1}` (the admin audit view and account history, Phase 13). Entries never contain an email address.

**`ACCOUNT_DELETED` entries contain no user id or email** (R5): only the role and the time.

**Retention (organization entries).**

| When | What happens to the entries |
|---|---|
| The organization exists | Kept in full, including the admin's rejection and suspension reasons (`details.reason`, free text) |
| A person deletes their account | Their `actorId` and `subjectId` are removed. The event, time, role and other details stay. Reasons are **not** edited if the organization remains, so a reason that names them still does |
| The organization is permanently deleted (its only member deletes their account) | Every `details.reason` for it is erased and `details.reasonRedacted: true` is set, in the same transaction. Action, time, role, `targetId`, `details.revision` and the `actorId` of people who still have accounts (including the reviewing admin) stay. If the deletion rolls back, nothing is redacted |

**Challenge entries** are kept after a challenge is archived or deleted. **Edits to a draft's text, limits or reference solution leave no entry**: creation, test changes, publication, new versions, discards, archiving, deletion and requested version checks do.

Audit entries have no expiry.

**Accounts (Phase 13).** Suspension entries (`targetType: USER`) carry the reason. Account deletion removes `targetId` and `subjectId` and replaces the reason with `reasonRedacted: true`. Targets that are people are referenced only while those people exist.

**Phase 9 additions:** `skills` has `retiredAt` and `availabilityAtRetirement` (set by seeding); the audit action `EVIDENCE_RECALCULATION_REQUESTED` with target type `STUDENT`. Account deletion hard-deletes `skillEvidence` and `evidenceStates` and removes the student from audit targets.

### 2.20 `skillInsights` and `aiUsage` (owner: insights) — Phase 14

`skillInsights`, one per student (unique `studentId`): `consentVersion`, `consentedAt`, `analysis` (`summary`, `skillNotes[{slug, note}]`, `recommendations[{challengeId, versionNumber, reason}]`), `fingerprint`, `provider`, `model`, `promptVersion`, `generatedAt`, `leaseToken`, `leaseUntil`, `expiresAt` (TTL index, 90 days after the last generation attempt or result). The prompt and what was sent are not stored. Nothing reads this collection to decide a status, result or ranking. Account deletion removes it.

`aiUsage`, one per UTC day (`_id` = `YYYY-MM-DD`): `calls`, `inputTokens`, `outputTokens`. No personal data. `calls` is raised before each provider call and is the platform's spending cap.

### 2.21 `emailStats` (owner: the jobs worker) — Phase 15

One per UTC day and email template (unique): `day`, `template` (only the known template names, checked by the recorder and the model), `accepted`, `retried`, `failed`, `dropped`. **No recipient, user, token or message**, so account deletion has nothing to remove. It is in MongoDB so that failures stay visible after jobs are removed or Redis is lost. Per-email state is not stored: waiting, processing and retrying are the queue's job counts. `accepted` means the transport took the message, not that it arrived. Read only by the admin operations page. No expiry.

## 3. Query patterns → index map

| Query | Collection | Index used |
|---|---|---|
| Login by email | users | `email` |
| Refresh token lookup | refreshTokens | `tokenHash` |
| Session check (every authenticated request) | sessions | `_id` |
| Skill search (name word / alias prefix) | skills | `status, category, nameKey` / `aliasKeys` |
| Own profile; claim counter update | studentProfiles | `userId` |
| Public profile by token | studentProfiles | `publicLink.tokenHash` |
| A student's claims | studentSkills | `studentId, skillId` |
| Student's submission history (cursor on `createdAt, _id`) | submissions | `studentId, createdAt` |
| History of one challenge | submissions | `studentId, challengeSlug, createdAt` |
| A repeated request; the retry of a submission | submissions | `studentId, requestId` / `retryOf` |
| Evidence recalculation input | submissions + evaluations | `{studentId, createdAt}` prefix; evaluations by `_id` |
| Challenge explorer and its filters (cursor on `publishedAt, _id`) | challenges | `status, publishedAt` / `status, listing.difficulty` / `status, listing.skillIds`; a title search filters within the status index |
| Challenge page | challenges, then challengeVersions and challengeTestCases | `slug`, then `_id` |
| Admin challenge list (cursor on `createdAt, _id`) | challenges | `createdAt` |
| Versions of a challenge; is a test record still used | challengeVersions | `challengeId, number` |
| Delete a never-published challenge's tests | challengeTestCases | `challengeId` |
| Load tests for grading and validation | challengeVersions, challengeTestCases | `_id` |
| A submission's result | evaluations | `_id` |
| Newest check of a version; versions not yet checked by an image | challengeValidations | `challengeVersionId, finishedAt` (the sweep's lookup by `imageId` scans the collection) |
| My organization; is the caller a member | organizationMembers | `userId` / `orgId, userId` |
| Member list; owners of an organization | organizationMembers | `orgId, userId` / `orgId, role` |
| Admin review queue (cursor on `submittedAt, _id`) | organizations | `status, submittedAt, _id` |
| Invitation by token | organizationInvites | `tokenHash` |
| Pending invitations; those a member sent | organizationInvites | `orgId, status, createdAt` |
| Invitations to an address (account deletion) | organizationInvites | `email` |
| Review history; reason redaction | auditLogs | `targetType, targetId, at` |
| Audit entries by actor (account deletion) | auditLogs | `actorId, at` |
| What was done to a person (account history, account deletion) | auditLogs | `subjectId, at` |
| **Not indexed**, account deletion only | organizationInvites `invitedBy`, `acceptedBy`; organizations `createdBy` | Full collection scan. Fine at MVP size; add indexes before `auditLogs` grows large |
| Discovery | skillEvidence | see §2.14 |
| Organization shortlist (cursor on `createdAt, _id`); is a candidate saved | savedCandidates | `orgId, createdAt, _id` / `orgId, studentId` |
| Notes about a candidate; note counts | candidateNotes | `orgId, studentId, createdAt` |
| Shortlist and notes about a student (account deletion) | savedCandidates, candidateNotes | `studentId` |
| Recovery sweep | submissions | `state, dispatch.nextAttemptAt` / `state, lease.expiresAt` |

## 4. Deletion and archival behavior

| Entity | Behavior |
|---|---|
| User delete (P5, R5) | **Hard delete; nothing is merely marked as deleted.** Pseudonymized records count as personal data, not anonymous data.<br/>1. Re-authenticate with the password; admins can't delete through the API.<br/>2. Revoke every session and **commit** that first, only if the password is still the verified one (R7).<br/>3. In **one transaction**, run `ACCOUNT_DELETION_STEPS` (`backend/src/modules/users/accountDeletion.service.js`). Implemented order: `refreshTokens` → `sessions` → `authTokens` → `skillEvidence` → `evidenceStates` (Phase 9) → `skillInsights` (Phase 14) → `evidenceRebuildCursor` (Phase 13) → `evaluations` (Phase 8) → `submissions` (source code included; Phase 7) → `studentSkills` → `studentProfiles` (including the public-link hash) → `candidateShortlisting` (shortlist entries and notes about the person; Phase 12) → `shortlistReferences` (`savedBy`, `authorId`) → `organizationMembership` → `organizationReferences` → `auditReferences` → `users`. Write an audit entry with no identity. The `users` step deletes only if the account is still there with the verified password (R7, P5-17), so only one of several overlapping deletions succeeds and is audited. Any failure rolls back every step. A step may first **check** that deletion is allowed (before step 2).<br/>4. Later phases add their own steps.<br/>5. Kept: **aggregate counters only**, such as `challenges.stats.*` and platform totals. They hold no identifiers, so they can't be linked back to anyone.<br/>Each new step must extend the "no leftovers" tests (`accountDeletion.test.js`, `organizationDeletion.test.js`), which search every collection for the user's id, email, session ids, token hashes, profile id and text, public-link hash, claim ids and organization references. Skills are platform data and stay. |
| User (employer) delete (P5-7) | The only owner of an organization with other members gets `409 LAST_OWNER` and nothing changes (they can promote someone, or remove the others, which works in every status). Otherwise: membership removed and their pending invitations revoked; if they were the only member, the organization is deleted (below). Invitations to their address are deleted; `invitedBy`, `acceptedBy`, `createdBy` and audit `actorId` / `subjectId` are cleared. Shortlist entries and notes they made stay with the organization with **`savedBy` and `authorId` cleared** (shown as "Former member") |
| User suspend | `status=SUSPENDED`; sessions revoked; unused password-reset tokens deleted; hidden from discovery and the public link. No data is removed (auth-design §5.1) |
| Organization suspend | Members lose discovery and shortlist access immediately; data is kept |
| Organization delete | Only when its only member deletes their account: the organization (including the current review note), its invitations, shortlist and notes are hard-deleted. Audit entries stay, with free-text review reasons erased (§2.19) |
| Skill | Set `INACTIVE`, never deleted. Inactive skills can't be newly claimed or tagged; existing claims and evidence stay intact and readable |
| Challenge | Only a never-published challenge can be deleted, with its draft and test cases; its audit entries stay. A published one can only be archived, one way, with no draft pending (P6-9). Archived challenges keep every version and keep counting toward evidence (E7) |
| Challenge version | A draft can be discarded (never the only version). Published versions are never changed or deleted |
| Test case | Never updated. Deleted only when no version refers to it (§2.11) |
| Submission / Evaluation | What was sent is never changed, and nothing is deleted, **except** that account deletion hard-deletes all of the owner's submissions and evaluations (R5). A job or worker still holding an id then matches nothing |

## 5. Validation layers

1. **zod at the API boundary:** shape, lengths, formats, enums. Unknown keys are rejected (`.strict()`).
2. **Mongoose schema:** required fields, enums, `maxlength`, `min`/`max`. This is a second line of defense and covers worker writes.
3. **Unique indexes:** real constraints, not checks in application code (claims, one organization per employer, one pending invitation per address, challenge address, version number, one draft per challenge, submission request id, one retry per submission, one evaluation per claim; later: saved candidates).
4. **Service invariants:** the 30-claim limit (transactional counter, §2.6a), at least one owner per organization (organization guard, §2.9a), the publish checklist and frozen published versions (§2.10a). A reference solution must pass in the sandbox before a version counts as validated, and only validated versions are graded.

**Run `npm run db:indexes` in production on every deploy** (deployment §2a). It creates what is missing and drops nothing; `-- --drop-stale` deliberately removes or replaces what the models no longer declare. Outside production the API creates missing indexes after connecting (P7-13): it only adds, and reports an index that exists differently instead of replacing it. In production it only reports missing indexes. Tests build indexes explicitly. Several guarantees above depend on the unique indexes.

## 6. Index inventory

69 indexes besides `_id`, as the models declare them (2026-12-05). `↓` is descending. The unique ones are constraints the application relies on; the TTL ones delete expired documents.

| Collection | Indexes besides `_id` |
|---|---|
| aiusages | none |
| auditlogs | `action, at ↓`; `targetType, targetId, at ↓`; `actorId, at ↓`; `at ↓, _id ↓`; `subjectId, at ↓` |
| authtokens | `tokenHash` (unique); `userId, purpose`; `expiresAt` (TTL 0 s) |
| candidatenotes | `orgId, studentId, createdAt ↓`; `studentId` |
| challenges | `slug` (unique); `status, publishedAt ↓, _id ↓`; `status, listing.difficulty, publishedAt ↓, _id ↓`; `status, listing.skillIds, publishedAt ↓, _id ↓`; `createdAt ↓, _id ↓` |
| challengetestcases | `challengeId` |
| challengevalidations | `challengeVersionId, finishedAt ↓` |
| challengeversions | `challengeId, number` (unique); `challengeId` (unique, partial) |
| emailstats | `day, template` (unique) |
| evaluations | `submissionId, claim` (unique); `studentId, challengeId` |
| evidencerebuilds | `open` (unique, partial); `requestedAt ↓` |
| evidencestates | `studentId` (unique); `dueAt` (partial) |
| organizationinvites | `tokenHash` (unique); `orgId, email` (unique, partial); `orgId, status, createdAt ↓`; `email`; `expiresAt` (TTL 2592000 s) |
| organizationmembers | `userId` (unique); `orgId, userId` (unique); `orgId, role` |
| organizations | `slug` (unique); `status, submittedAt, _id` |
| refreshtokens | `tokenHash` (unique); `sessionId`; `expiresAt` (TTL 0 s) |
| savedcandidates | `orgId, studentId` (unique); `orgId, createdAt ↓, _id ↓`; `studentId` |
| sessions | `userId, revokedAt`; `absoluteExpiresAt` (TTL 0 s) |
| skillevidences | `studentId, skillId` (unique); `skillId, uniquePassed ↓, studentId, level` |
| skillinsights | `studentId` (unique); `expiresAt` (TTL 0 s) |
| skills | `slug` (unique); `nameKey` (unique); `status, category, nameKey`; `aliasKeys`; `languageKey` (unique, partial) |
| studentprofiles | `userId` (unique); `publicLink.tokenHash` (unique, partial) |
| studentskills | `studentId, skillId` (unique); `studentId, createdAt ↓`; `skillId` |
| submissions | `studentId, createdAt ↓, _id ↓`; `studentId, challengeSlug, createdAt ↓, _id ↓`; `studentId, requestId` (unique); `retryOf` (unique, partial); `state, dispatch.nextAttemptAt`; `state, lease.expiresAt`; `state, studentId`; `state, createdAt` |
| users | `email` (unique); `createdAt ↓, _id ↓`; `role, status, createdAt ↓` |
