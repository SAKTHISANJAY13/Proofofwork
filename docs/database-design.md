# Database Design — ProofWork (MongoDB + Mongoose)

## 0. Conventions

- Every collection has `_id: ObjectId`, `createdAt` and `updatedAt` (Mongoose `timestamps`), unless stated otherwise.
- Reference fields are `ObjectId` values with `ref` set. Names end in `Id`, or `Ids` for arrays.
- Enums are defined once in `packages/shared/src/constants` and reused by zod validators.
- Strings are trimmed. Emails are lowercased. Free-text fields used for matching keep a normalized copy (`nameKey`, `aliasKeys`, `educationKeys`): Unicode NFKC, lowercase, whitespace collapsed (accents are kept). The function is `normalizeKey` in `@proofwork/shared/text`.
- **Ownership** says which module writes a collection. Other modules read only.
- MongoDB runs as a replica set, even a single node in development. That allows multi-document transactions where noted (e.g., creating an organization and its owner membership together).

**Implemented so far:** `users`, `sessions`, `refreshTokens`, `authTokens`, `auditLogs` (Phase 3); `skills`, `studentProfiles`, `studentSkills` (Phase 4). The other collections are the approved design for later phases.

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
  challenges ||--o{ challengeTestCases : has
  challenges ||--o{ submissions : receives
  users ||--o{ submissions : makes
  submissions ||--o{ evaluations : "graded by (append-only)"
  users ||--o{ skillEvidence : has
  skills ||--o{ skillEvidence : for
  skillEvidence ||--o{ skillEvidenceEvents : history
  users ||--o| candidateSearchIndex : "read model"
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
| dataVersion | Number = 0 | Concurrency guard for student data (§2.6b). Never returned by the API |

Indexes: `{email: 1}` unique (implemented) · `{role: 1, status: 1, createdAt: -1}` for the admin user list, added in Phase 13.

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

There is no `fullName` here (see `users`). Phase 9 adds `evidenceSeq` and `evidenceAppliedSeq` (evidence-rules §6).

Indexes: `{userId: 1}` unique · `{'publicLink.tokenHash': 1}` unique, partial (only documents where it is a string).

### 2.5 `skills` (owner: skills)

The platform taxonomy (R1; list in evidence-rules §9). Loaded from the versioned file `backend/src/scripts/seed/skills.data.js` with `npm run seed:skills` until the admin UI (Phase 13).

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
| claimVersion | Number = 0 | Concurrency guard against retirement (§2.6a). Not a usage statistic (removals don't lower it); never returned by the API |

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

**Evidence status** is never stored on a claim or accepted from a client. Until Phase 9 the API reports every claim as `CLAIMED`. Phase 9 also triggers an evidence recalculation on claim and removal.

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

So no claim commits after its skill's retirement. Anything that retires a skill must do so by writing the skill document (the seed script does; so must the Phase 13 admin tool). The write doesn't change `updatedAt`.

**Cost:** simultaneous claims of the *same* skill commit one at a time. Measured locally: 200 at once took about 1.2 s (about 0.07 s without the guard). The guard is the last step, so the document is held briefly.

**Reconciliation.** `npm run db:reconcile-claims` recomputes every counter from the claim records and creates a missing profile for orphaned claims. It is idempotent and never changes claims.
- Needed only for a database holding profiles written before the counter existed (a profile without the field refuses new claims until reconciled), or after manual data edits.
- Run it **while the API is stopped or idle**: it reads the counts first and writes afterwards, so claims made during the run could leave a counter wrong.

#### 2.6b User guard (`users.dataVersion`)

A request that passed authentication could still be writing while the account is being deleted. So every transaction that can **create or overwrite** student data (profile update, visibility change, public-link creation, claim) first increments `users.dataVersion`, matching only an `ACTIVE` user. It therefore write-conflicts with the deletion of that same document: whichever transaction commits second retries, sees the result, and a deleted account gets nothing written. Removing a claim and revoking a link don't need the guard: they cannot create data.

### 2.7 `organizations` (owner: organizations)

| Field | Type | Notes |
|---|---|---|
| name | String (2–120) | |
| slug | String | **unique** |
| website | String (https URL), optional | |
| description | String (≤2000) | |
| status | enum `PENDING \| ACTIVE \| SUSPENDED` | default `PENDING` (P3) |
| createdBy | ObjectId → users | |
| reviewedBy, reviewedAt, reviewNote | | Admin audit |

Indexes: `{slug: 1}` unique · `{status: 1, createdAt: -1}`.

### 2.8 `organizationMembers` (owner: organizations)

| Field | Type | Notes |
|---|---|---|
| orgId | ObjectId → organizations | |
| userId | ObjectId → users (role EMPLOYER) | |
| role | enum `OWNER \| RECRUITER` | |

Indexes: `{orgId: 1, userId: 1}` unique · **`{userId: 1}` unique** (enforces D1: one organization per employer).

Rule enforced in the service: an organization always keeps at least one OWNER. The last owner cannot leave or be demoted.

### 2.9 `organizationInvites` (owner: organizations)

| Field | Type | Notes |
|---|---|---|
| orgId | ObjectId | |
| email | String (lowercased) | |
| role | enum `OWNER \| RECRUITER` | |
| tokenHash | String | **unique** |
| invitedBy | ObjectId | |
| expiresAt | Date | 7 days |
| acceptedAt, acceptedBy, revokedAt | | |

Indexes: `{tokenHash: 1}` unique · `{orgId: 1, email: 1, acceptedAt: 1}` · TTL `{expiresAt: 1}` with a 30-day grace period (kept for audit, then removed).

### 2.10 `challenges` (owner: challenges; written by admin)

| Field | Type | Notes |
|---|---|---|
| slug | String | **unique** |
| title | String | |
| statement | String (Markdown) | Rendered with sanitization |
| inputFormat, outputFormat, constraints | String (Markdown) | |
| examples | [`{input, output, explanation}`] | Shown to students; always duplicated as PUBLIC test cases |
| difficulty | enum `EASY \| MEDIUM \| HARD` | |
| skillIds | [ObjectId → skills] | Current tags (topic + umbrella). Language skills are not tagged; they come from the submission (E3) |
| skillTagsVersion | Number | +1 on every tag change |
| retroTag | `{version, skillIds, appliedAt, appliedBy, reason}` \| null | Set by "apply retroactively" (E6, evidence-rules §4) |
| limits | `{timeLimitMs, memoryLimitMb}` | defaults 1000 / 256 |
| languages | [enum] | `['cpp17']` |
| status | enum `DRAFT \| PUBLISHED \| ARCHIVED` | |
| testSetVersion | Number | +1 on any test-case change |
| referenceSolution | `{language, sourceCode}` | Admin-only; `select: false` |
| referenceValidatedAt | Date \| null | Set when the reference solution is ACCEPTED on the current test-set version; required for publishing |
| publishedAt, archivedAt | Date | |
| stats | `{submissionCount, acceptedCount, solverCount}` | Approximate, updated by the jobs worker; for display only, never used for evidence |

Indexes: `{slug: 1}` unique · `{status: 1, difficulty: 1, publishedAt: -1}` · `{status: 1, skillIds: 1}` · text index on `title` (explorer search).

### 2.11 `challengeTestCases` (owner: challenges)

A separate collection, so that **no challenge query can ever project hidden data**.

| Field | Type | Notes |
|---|---|---|
| challengeId | ObjectId | |
| visibility | enum `PUBLIC \| HIDDEN` | |
| order | Number | |
| input | String | ≤ 1 MB per case (MVP) |
| expectedOutput | String | ≤ 1 MB per case |
| explanation | String, optional | Public cases only |

Indexes: `{challengeId: 1, visibility: 1, order: 1}`.

Limits enforced in the service: ≤ 50 cases per challenge; ≤ 20 MB total input per challenge.

Only the admin module and the execution worker read hidden cases. In the shared model the `input` and `expectedOutput` fields are `select: false`, so a query has to request them explicitly.

### 2.12 `submissions` (owner: submissions; state fields written by the execution worker)

Fields that **never change** are set at creation and never updated:

| Field | Type | Notes |
|---|---|---|
| studentId | ObjectId → users | |
| challengeId | ObjectId → challenges | |
| language | enum `cpp17` | |
| sourceCode | String | ≤ 64 KB; `select: false` by default |
| sourceHash | String | SHA-256; supports future duplicate and similarity analysis |
| challengeSnapshot | `{difficulty, skillIds, skillTagsVersion, testSetVersion, limits}` | Taken at submit time (ADR-5) |

Fields that **change** reflect only the evaluation state:

| Field | Type | Notes |
|---|---|---|
| state | enum `QUEUED \| RUNNING \| COMPLETED \| INTERNAL_ERROR` | |
| currentAttempt | Number (starts 1) | Increased by retry or regrade |
| lease | `{workerId, expiresAt}` \| null | Set while RUNNING |
| latestEvaluationId | ObjectId \| null | |
| latestVerdict, latestScore, latestTestsPassed, latestTestsTotal | | Copied from the latest evaluation, for list views |
| enqueuedAt, evidenceEnqueuedAt | Date | Used by recovery sweeps |

Indexes:
- `{studentId: 1, createdAt: -1}`: history
- `{studentId: 1, challengeId: 1, createdAt: -1}`: attempts per challenge, evidence recalculation
- `{challengeId: 1, createdAt: -1}`: regrade
- `{state: 1, enqueuedAt: 1}`: reaper, admin monitor
- `{state: 1, 'lease.expiresAt': 1}`: lease reaper

Immutability is enforced in three places:
- A Mongoose `pre('updateOne'|'findOneAndUpdate')` guard rejects updates that touch the never-changing fields.
- No API endpoint updates or deletes submissions.
- A unit test asserts the guard.

### 2.13 `evaluations` (owner: execution worker): append-only

| Field | Type | Notes |
|---|---|---|
| submissionId | ObjectId | |
| studentId, challengeId | ObjectId | Copied from the submission for evidence queries |
| attempt | Number | |
| reason | enum `INITIAL \| RETRY \| REGRADE` | |
| verdict | enum `ACCEPTED \| WRONG_ANSWER \| COMPILATION_ERROR \| TIME_LIMIT_EXCEEDED \| RUNTIME_ERROR \| MEMORY_LIMIT_EXCEEDED \| INTERNAL_ERROR` | |
| countable | Boolean | false only for `INTERNAL_ERROR` |
| testsPassed, testsTotal | Number | |
| score | Number 0–100 | `round(100 × passed / total)`; informational only (E4) |
| maxCpuTimeMs, maxWallTimeMs, maxMemoryKb | Number | |
| compileOutput | String | ≤ 16 KB; paths sanitized |
| tests | [`{testCaseId, visibility, verdict, cpuTimeMs, memoryKb, stdoutPreview?}`] | `stdoutPreview` (≤ 2 KB) **for PUBLIC cases only** |
| firstFailure | `{visibility, verdict}` \| null | No index or details for hidden failures (S5) |
| testSetVersion | Number | Version actually used |
| infra | `{workerId, sandboxRuntime, imageDigest, errorCode?, errorMessage?}` | `errorMessage` is admin-only |
| startedAt, finishedAt | Date | |

Indexes:
- `{submissionId: 1, attempt: 1}` **unique**: idempotent persistence
- `{studentId: 1, challengeId: 1}`: evidence
- `{verdict: 1, finishedAt: -1}`: admin monitor
- `{challengeId: 1, finishedAt: -1}`

### 2.14 `skillEvidence` (owner: evidence engine): read model

One document per (student, skill) where the student has a claim **or** countable evidence.

| Field | Type | Notes |
|---|---|---|
| studentId, skillId | ObjectId | |
| claimed | Boolean | E2: separate from evidence |
| status | enum `CLAIMED \| ASSESSED \| PARTIALLY_DEMONSTRATED \| DEMONSTRATED` | |
| metrics | `{uniqueAttempted, uniquePassed, totalAttempts, passRate, byDifficulty: {EASY:{attempted,passed}, MEDIUM:{…}, HARD:{…}}, passedTopicCount?, firstAssessedAt, lastAssessedAt}` | |
| ruleProgress | `{coverage, coverageCapped, requirements: [{key, required, actual, met}]}` | Drives the explanation shown in the UI |
| contributions | [`{challengeId, difficulty, attempts, passed, bestEvaluationId, bestSubmissionId, bestVerdict, bestScore, firstPassedAt, lastAttemptAt}`] | One entry per unique challenge, so it's bounded by the number of challenges |
| rulesVersion | String | e.g. `v1` |
| basedOnSeq | Number | seq of the recalculation that wrote this row (for debugging; the guard lives on studentProfiles, fields added in Phase 9) |
| inputsHash | String | SHA-256 of the canonical inputs |
| computedAt | Date | |

Indexes: `{studentId: 1, skillId: 1}` **unique** · `{skillId: 1, status: 1}` (admin stats) · `{rulesVersion: 1}` (backfill progress).

### 2.15 `skillEvidenceEvents` (owner: evidence engine): append-only history

| Field | Type | Notes |
|---|---|---|
| studentId, skillId | ObjectId | |
| fromStatus, toStatus | enum \| null | |
| rulesVersion | String | |
| trigger | `{type: EVALUATION \| CLAIM \| RETAG \| COVERAGE \| BACKFILL \| REGRADE, refId}` | |
| at | Date | |

Written only when the status changes. Index: `{studentId: 1, skillId: 1, at: -1}`.

### 2.16 `candidateSearchIndex` (owner: evidence engine): discovery read model

One document per student with `visibility.discoverable = true` and user status `ACTIVE`.

| Field | Type | Notes |
|---|---|---|
| studentId | ObjectId | **unique** |
| fullName, headline | String | display |
| institutionNorm, degreeNorm, graduationYear | | filters, copied from `studentProfiles.educationKeys` and `education` |
| skills | [`{skillId, status, statusRank, uniquePassed, lastAssessedAt}`] | statusRank: CLAIMED=0, ASSESSED=1, PARTIAL=2, DEMONSTRATED=3 |
| demonstratedSkillIds | [ObjectId] | fast path for the most common filter |
| totals | `{demonstratedCount, uniquePassed, passedByDifficulty: {EASY, MEDIUM, HARD}}` | sort and filter |
| lastAssessedAt | Date | |
| basedOnSeq | Number | seq of the recalculation that wrote it |

Indexes (chosen from the actual discovery queries in api-contracts §8):
- `{studentId: 1}` unique
- `{demonstratedSkillIds: 1, 'totals.demonstratedCount': -1, _id: 1}`
- `{'skills.skillId': 1, 'skills.statusRank': 1}` (multikey, for `$elemMatch`)
- `{graduationYear: 1}` · `{institutionNorm: 1}`
- `{lastAssessedAt: -1, _id: 1}` · `{'totals.uniquePassed': -1, _id: 1}`: sort + cursor

**Privacy invariant:** when a student turns off `discoverable`, is suspended or deletes their account, the API deletes this document **synchronously** in the same request. Candidate endpoints also re-check live visibility, so the index alone never grants access.

### 2.17 `savedCandidates` (owner: candidates)

| Field | Type |
|---|---|
| orgId, studentId, savedBy | ObjectId |

Indexes: `{orgId: 1, studentId: 1}` unique · `{orgId: 1, createdAt: -1}`.

### 2.18 `candidateNotes` (owner: candidates)

| Field | Type | Notes |
|---|---|---|
| orgId, studentId, authorId | ObjectId | |
| body | String ≤ 4000 | plain text |
| editedAt | Date | |

Index: `{orgId: 1, studentId: 1, createdAt: -1}`.

Notes are editable by their author and deletable by the author or an OWNER.

### 2.19 `auditLogs` (owner: admin)

Implemented in Phase 3: `{action, role, details, at}` with `action ∈ ACCOUNT_DELETED | ADMIN_CREATED`. Index `{action: 1, at: -1}`.

**`ACCOUNT_DELETED` entries contain no user id or email** (R5): only the role and the time.

Phase 13 adds `actorId`, `targetType` and `targetId` for admin actions (approve or suspend an organization, suspend a user, publish, retag, regrade, backfill, view source code) and organization ownership changes. It also adds indexes `{targetType: 1, targetId: 1, at: -1}` · `{actorId: 1, at: -1}`. Targets that are people are referenced only while those people exist. Account deletion removes or anonymizes audit references to them.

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
| Student's submission history | submissions | `studentId, createdAt` |
| Attempts on one challenge | submissions | `studentId, challengeId, createdAt` |
| Evidence recalculation input | evaluations + submissions | `studentId, challengeId` |
| Challenge explorer | challenges | `status, difficulty, publishedAt` / `status, skillIds` |
| Load tests for execution | challengeTestCases | `challengeId, visibility, order` |
| Discovery | candidateSearchIndex | see §2.16 |
| Organization shortlist | savedCandidates | `orgId, createdAt` |
| Reaper | submissions | `state, enqueuedAt` / `state, lease.expiresAt` |

## 4. Deletion and archival behavior

| Entity | Behavior |
|---|---|
| User delete (P5, R5) | **Hard delete; nothing is merely marked as deleted.** Pseudonymized records count as personal data, not anonymous data.<br/>1. Re-authenticate with the password; admins can't delete through the API.<br/>2. Revoke every session and **commit** that first.<br/>3. In **one transaction**, run `ACCOUNT_DELETION_STEPS` (`backend/src/modules/users/accountDeletion.service.js`). Implemented order: `refreshTokens` → `sessions` → `authTokens` → `studentSkills` → `studentProfiles` (including the public-link hash) → `users`. Write an audit entry with no identity. Any failure rolls back every step.<br/>4. Later phases add their steps: skillEvidence, skillEvidenceEvents, candidateSearchIndex, savedCandidates and candidateNotes about the student; **submissions (including source code) and evaluations are deleted**.<br/>5. Kept: **aggregate counters only**, such as `challenges.stats.*` and platform totals. They hold no identifiers, so they can't be linked back to anyone.<br/>Each new step must extend the "no leftovers" test, which searches every collection for the user's id, email, session ids, token hashes, profile id and text, public-link hash and claim ids. Skills are platform data and stay. |
| User (employer) delete | Membership removed. Phase 5 adds a check blocking deletion if they're the last OWNER of an organization with other members. Notes they wrote stay with the organization with **`authorId` cleared** (shown as "Former member"), so no reference to the deleted person remains |
| User suspend | `status=SUSPENDED`; sessions revoked; candidateSearchIndex entry removed; profile hidden |
| Organization suspend | Members lose discovery and shortlist access immediately; data is kept |
| Skill | Set `INACTIVE`, never deleted. Inactive skills can't be newly claimed or tagged; existing claims and evidence stay intact and readable |
| Challenge | DRAFT can be deleted (along with its test cases) if it has no submissions; PUBLISHED → ARCHIVED only; archived challenges keep counting toward evidence (E7) |
| Test case | Can be edited or deleted freely (it bumps `testSetVersion`); old evaluations keep their own `testSetVersion` |
| Submission / Evaluation | Never changed or deleted, **except** that account deletion hard-deletes all of the owner's submissions and evaluations (R5) |

## 5. Validation layers

1. **zod at the API boundary:** shape, lengths, formats, enums. Unknown keys are rejected (`.strict()`).
2. **Mongoose schema:** required fields, enums, `maxlength`, `min`/`max`. This is a second line of defense and covers worker writes.
3. **Unique indexes:** real constraints, not checks in application code (claims, membership, evaluation attempt, saved candidate).
4. **Service invariants:** the 30-claim limit (transactional counter, §2.6a), last owner, publishing requires a validated reference solution, at most one organization per employer.

Indexes are created by a migration script (`npm run db:indexes`) in production rather than by `autoIndex`. `autoIndex` is enabled only in development and tests.
