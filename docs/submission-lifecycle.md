# Submission → Evaluation → Evidence Lifecycle

**Implementation status:** §1–§8 describe the running system (Phases 7 and 8). Code is compiled, run and judged only by a worker with a sandbox configured, which is for local development only (execution-security.md); without one, submissions stay queued. §9 is the approved design for later phases.

```text
Browser ─> API ─> MongoDB (the truth) ─> Redis / BullMQ ("look now") ─> worker ─> MongoDB ─> Browser
```

MongoDB holds every submission and everything needed to process it. Redis only carries ids. Losing all of Redis loses no work.

## 1. States

```mermaid
stateDiagram-v2
  [*] --> QUEUED: stored by the API
  QUEUED --> PROCESSING: a worker claims it (claims + 1)
  PROCESSING --> COMPLETED: settled with a verdict
  PROCESSING --> QUEUED: released, or the lease expired
  PROCESSING --> INTERNAL_ERROR: the same, with no claim or no fault left
  COMPLETED --> [*]
  INTERNAL_ERROR --> [*]
```

| State | Meaning |
|---|---|
| `QUEUED` | Waiting for a worker, including between claims. A retry wait is `QUEUED` with `claims > 0`; there is no separate state for it |
| `PROCESSING` | A worker holds a valid lease and is compiling or testing |
| `COMPLETED` | Judged. Has a verdict and one evaluation. Final |
| `INTERNAL_ERROR` | The platform gave up on this record. Final for it. Never the student's fault, and never counted against them. The student may retry (§5) |

**A state is not a verdict.** Verdicts are `ACCEPTED`, `WRONG_ANSWER`, `COMPILATION_ERROR`, `TIME_LIMIT_EXCEEDED`, `RUNTIME_ERROR` and `MEMORY_LIMIT_EXCEEDED`. A platform failure is never one: it ends as the state `INTERNAL_ERROR` with a `null` verdict and no evaluation (P8-8). `verdict` and `evaluationId` are written only by settling, together with `COMPLETED`.

### Transitions

All of them are defined once, in `packages/shared/src/submissions/`, and used by both the API and the worker. Each is one conditional update that names what it expects to find, so a late, repeated or concurrent caller changes nothing.

| From → to | Function | Only if |
|---|---|---|
| new → `QUEUED` | API insert (`initialProcessing`) | the version is eligible (§2) |
| `QUEUED` → `PROCESSING` | `claimSubmission` | `claims < 10`; stores a lease with a fresh random token |
| `PROCESSING` (renew) | `renewLease` | the token matches **and** the lease hasn't expired |
| `PROCESSING` → `COMPLETED` | `settleSubmission` | one transaction: the token matches, and the evaluation is inserted. Both or neither |
| `PROCESSING` → `QUEUED` | `releaseSubmission` | the token matches; claims and faults left |
| `PROCESSING` → `QUEUED` | `releaseExpiredLeases` | the lease has expired (checked again in the write); claims left |
| `PROCESSING` → `INTERNAL_ERROR` | either of the two above | the third fault (`EVALUATION_FAULTS`) or the tenth claim (`CLAIMS_EXHAUSTED`) |

The model backs this up: fields that were sent can't be updated at all; `claims` and `faults` can only be incremented by one; a result can be written only by an update that settles; a state change must filter by the current state; upserts, replacements, `save()` on an existing document and pipeline updates are refused. `bulkWrite`, `insertMany` and the raw driver would skip these hooks, and nothing uses them on submissions.

## 2. Accepting a submission (API)

1. `authenticate` → `requireRole(STUDENT)` → `requireVerified` → CSRF → rate limits (5/min **and** 100/24 h, shared with retry, refused if Redis is down) → parse (≤ 400 KB, only now) → validate.
2. **One transaction:**
   1. the account guard (`guardActiveUser`), which orders this against account deletion and the same student's other requests;
   2. if this student already used the `requestId`, return that submission (or `409 CONFLICT` if the request differs), even if the challenge has changed since;
   3. read the challenge: published (else `404` or `410`), the **stated version is the current one** (else `409 CHALLENGE_UPDATED`), and it accepts the language;
   4. insert the submission, `QUEUED`, pinned to that version.
3. After the commit, offer it to the queue, waiting at most **2 s**.
4. Answer `202` **whether or not delivery worked**. If storing failed, the request fails and nothing is delivered.

A `202` means "saved". It never means evaluated.

### Version pinning and concurrency (P7-6, P7-7)

The request says which version the student read. Code is never moved to another one.

**Architectural decision.** A submission is accepted when its **transaction snapshot** shows the requested version published and current. The snapshot is taken at the transaction's first operation, the account guard. An archive that overlaps the transaction **doesn't invalidate** the submission: it stays pinned to the version it was sent for, and **may commit after the archive**. No write guard on the challenge is added to prevent this.

| The archive commits… | Result |
|---|---|
| Before the transaction's first operation | `410 GONE`; nothing stored |
| After that, while the transaction is open (before or after the challenge is read) | `202`, pinned; the submission commits **after** the archive |
| After the submission commits | The submission was already accepted |
| While open, and the transaction is then rerun after a write conflict | The rerun takes a new snapshot, sees the archive: `410` |

A new version published meanwhile is treated the same way: `409 CHALLENGE_UPDATED` if it came before the snapshot, otherwise accepted for the older version.

- **Why this is correct.** The transaction only reads the challenge; publishing and archiving never read submissions; published versions are frozen; only never-published challenges can be deleted. The result is the same as if the submission had come first.
- **What it buys.** Submissions to one challenge never wait for each other.
- **What it costs.** A `202` can arrive just after an administrator's archive committed, and a submission's `createdAt` can be later than the challenge's `archivedAt`. Later phases must not assume that an archived challenge has no newer submissions. The window is normally milliseconds, and never longer than MongoDB's transaction lifetime limit (60 s by default).
- **Contrast.** Skill claims promise more (nothing commits after a retirement, ADR-19) by writing the skill, so claims of one skill queue behind each other.

`submissions.races.test.js` ("an archive overlapping a submission") fixes each order and reads the commit order from the replica set's log.

### Repeating a request (P7-17)

The client sends a `requestId` (UUID), unique per student by index. The browser reuses it when it resends the same version, language and code after an unconfirmed attempt, so a lost response can't create a duplicate.

## 3. Delivery to the queue

| | |
|---|---|
| Queue / job | `evaluation` / `evaluate` |
| Payload | `{submissionId}` and nothing else (strict schema): no source code, test data, personal data or secrets |
| Job ID | `submission-<id>`. BullMQ rejects `:` in custom ids |
| Options | `attempts: 1`, `removeOnComplete: true`, `removeOnFail: true` |

The submission document is the outbox (P7-3): `dispatch.nextAttemptAt` says when it should next be offered.

`ensureEvaluationJob` (shared by API and worker) is idempotent. BullMQ silently ignores `add` for an id it already holds, **even for a finished or failed job**, so such a job is removed first. A waiting, delayed or active job is left alone.

BullMQ also prepares each `Queue` instance once and keeps the outcome: if Redis drops during that step, the instance fails for ever. Every producer therefore comes from `createRecoveringQueue` (the sweeper's, the API's submission queue and its email queue), which discards such an instance so the next use makes a new one.

| After | Next check |
|---|---|
| A delivery | 1, 2, 4, then every 5 minutes (to notice a lost job) |
| A failed delivery | 15 s |
| A released claim | 15 s, doubling with each claim, at most 5 minutes |
| A version becomes validated | At once, for its queued submissions |

**Delivery never uses a claim.** However long Redis is away, no submission moves towards failure.

## 4. Recovery sweep (jobs worker)

Every `SWEEP_INTERVAL_MS` (default 15 s), without overlapping runs:

1. Release expired leases, oldest first, up to 100 per run (→ `QUEUED`, or `INTERNAL_ERROR` on the last claim). Expiry adds no fault.
2. For queued submissions that are due, longest waiting first: **hold** (a conditional update, so only one sweeper delivers it) → deliver → record. It stops at the first failed delivery and tries again next time; the failed one moves behind those already waiting. Up to 1,000 per run.

**Order and capacity.** Whatever has been due longest goes first, and everything handled moves its due time into the future, so newer work can't push older work back for ever. With the default interval about 15,000 deliveries fit in 5 minutes. A larger backlog is still worked through in turn, with longer gaps than the table in §3.

It is stateless, safe in several processes at once, and driven entirely by MongoDB. It is a timer, not a BullMQ repeatable job, because such a job would be lost with Redis.

| Failure | Outcome |
|---|---|
| The API stops after committing | The sweep delivers it |
| Redis unreachable | New submissions are refused (the limits fail closed, `503`). Stored ones are delivered when it returns |
| Redis loses its data, or a job is deleted | Added again when next due: within 5 minutes, longer if the backlog exceeds the capacity above |
| Redis drops while a queue is being set up | That queue instance is replaced; delivery resumes without a restart |
| The same job delivered twice, or a stale job | The claim matches nothing; the job is consumed |
| A sweeper dies while holding a submission | Due again after 1 minute |
| A worker crashes | BullMQ may offer the job again; the claim is refused while the lease lives. The sweep releases it after expiry |
| A worker restarts or shuts down | It aborts its work, releases the claim and removes its container. **The claim stays counted**; no fault |
| A worker finishes late | Its token no longer matches: it can't change anything, and no evaluation is stored |
| A worker is killed mid-run | The lease expires and another claim judges it; the abandoned container is swept |
| The sandbox VM, Docker or the image is unavailable | The consumer pauses before claiming. An evaluation in progress is released without a fault. No claim is used while it lasts |
| An evaluation fails while the sandbox works | A fault; after three, `INTERNAL_ERROR` |
| The version isn't validated | Left queued without a claim until it is (§7) |
| MongoDB unreachable during a claim | The job fails and is removed; the sweep delivers again |
| MongoDB unreachable during release | The lease expires; the sweep releases it |
| Account deleted at any point | The records are gone; late writes match nothing and can't recreate them |

## 5. Claims, faults, leases and retries

| Count | Owner | Limit |
|---|---|---|
| BullMQ delivery attempts | BullMQ | 1 per job; jobs are recreated freely |
| **Claims** | MongoDB, `claims` | 10 per record, counted at claim time, never reset (P8-5) |
| **Faults** | MongoDB, `faults` | 3 per record: evaluations that failed although the sandbox passed a full check afterwards, and not because of the database |
| `attempt` | MongoDB | Position in a retry chain; 1 for an original |

Shutting down, losing the lease and outages add no fault. A lease lasts 120 s and is renewed every 30 s. The processor aborts its handler as soon as a renewal is refused, or the lease may have expired because renewals keep failing.

**Student retry** (only from `INTERNAL_ERROR`) creates a **new submission** (`retryOf`, `attempt + 1`, `claims = 0`) with the same code and the same pinned version. The original is not modified. At most one retry per submission (unique index); asking again returns it. It needs a verified email, counts towards the rate limits, and works after the challenge was archived or republished (P7-11).

## 6. Evaluation (execution role)

`worker/src/processors/evaluation.js` coordinates: it asks whether the submission may be claimed, claims, renews, releases and shuts down. It never reads source code or tests. The handler is `worker/src/evaluation/`:

1. **Before claiming:** the sandbox is the right daemon with the pinned image, and the pinned version is validated.
2. Load the **pinned** version (never the latest), its test records and, under the claim, the source.
3. Compile in a fresh container. A failure is `COMPILATION_ERROR`: no test is run.
4. Run **every** test, public ones first, each in a fresh container. Once 60 s of program run time are used, the rest fail as `TIME_LIMIT_EXCEEDED`.
5. Judge each test: platform failure (no verdict) → `MEMORY_LIMIT_EXCEEDED` → `TIME_LIMIT_EXCEEDED` → output too large (`WRONG_ANSWER`, noted) → `RUNTIME_ERROR` → comparison. The overall verdict is `ACCEPTED`, or that of the first failing test in the order run.
6. `settleSubmission` with the token. A deleted submission or a lost claim stores nothing.

The handler gets a deadline of 5 minutes; reaching it is a platform failure. Limits, comparison and what is kept: execution-security.md.

Without `SANDBOX_DOCKER_SOCKET` and `SANDBOX_IMAGE` no handler is built, the queue has no consumer and the worker logs that no sandbox is configured.

## 7. Validating challenge versions (P8-6)

Publishing needs structural checks only (P6-1). Before any submission is graded, the worker checks the published version: it compiles the reference solution with the same compiler and runs every test with the same limits and comparison (`worker/src/validation/`).

- All pass: `validatedAt` is set, once, and waiting submissions become due. It is the only change a published version allows.
- Otherwise the reason (no solution, didn't compile, tests failed) is recorded and shown to administrators; submissions stay queued. Fixing it means publishing a new version.
- Every published version not yet checked by the current image is queued by a sweep (each minute); an administrator can also ask (`POST …/versions/:number/validate`). A later failure never removes `validatedAt`.

## 8. What each party sees

| Data | Student (owner) | Anyone else, employers and admins included |
|---|---|---|
| State, verdict, tests passed of a submission | yes | no (`404` for another student, `403` for other roles) |
| Source code | in the detail view only | **no** |
| Compiler messages; per public test: verdict, time, memory, output preview | in the detail view | **no** |
| Hidden tests | how many there are and how many passed (S5) | administrators see the test data itself, never results |
| Pinned version, public parts | yes, even after replacement or archiving | other students only through the current challenge page |
| Claims, faults, leases, delivery data, failure reason, test record ids, worker, image | no | no |

The student's page polls `GET /api/submissions/:id/status` while the state can change: 1 s, then ×1.5 up to 5 s. It loads the details once the state is `COMPLETED` and stops at any final state, after 2 minutes ("Check again"), while the tab is hidden and when the session ends; errors double the wait (up to 30 s), and a `429` waits 30 s.

Source code that hasn't been submitted exists only in the browser tab's memory (P7-15).

## 9. Later phases (approved design, not built)

### 9.1 Regrade and requeue (not built; deferred in Phase 13)

Admin actions, audited. How they relate to the claim count, and which version a regrade judges against, are decided then. A regrade adds an evaluation; it changes none.

### 9.2 Evidence (implemented in Phase 9)

The settlement transaction also marks the student's evidence as due. The jobs worker recalculates it; there is no queue (evidence-rules §6). A submission without a stored evaluation contributes nothing, and a worker that lost its lease marks nothing.
