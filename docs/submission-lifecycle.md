# Submission → Evaluation → Evidence Lifecycle

## 1. States

```mermaid
stateDiagram-v2
  [*] --> QUEUED: POST /submissions (attempt=1)
  QUEUED --> RUNNING: worker claims (atomic, lease)
  RUNNING --> COMPLETED: evaluation persisted (student verdict)
  RUNNING --> QUEUED: infra error, BullMQ retry (attempts left)
  RUNNING --> QUEUED: lease expired (worker died) — reaper
  RUNNING --> INTERNAL_ERROR: infra error, retries exhausted
  INTERNAL_ERROR --> QUEUED: student retry / admin requeue (attempt+1)
  COMPLETED --> QUEUED: admin regrade (attempt+1)
```

`COMPLETED` covers every verdict caused by the student's own code: ACCEPTED, WA, CE, TLE, RE, MLE. `INTERNAL_ERROR` is the only state that means the platform failed.

## 2. Step by step

### A. API: accept the submission (synchronous, target < 100 ms)

1. Middleware: `authenticate → requireRole(STUDENT) → requireVerified → csrf → rateLimit(5/min, 100/day per student) → validate`.
2. Check `EXECUTION_ENABLED`. If false → `503`.
3. Load the challenge: it must be `PUBLISHED`, and its current version must support `cpp17`.
4. Insert the submission:
   - code, `sourceHash`, `challengeSnapshot` (challengeVersionId, versionNumber, difficulty, skillIds, limits): the version is **pinned**, so publishing or archiving afterwards changes nothing for this submission (P6-11)
   - `state=QUEUED`, `currentAttempt=1`, `enqueuedAt=now`
5. `evaluationQueue.add('evaluate', {submissionId, attempt: 1}, {jobId: 'eval:<id>:1', attempts: 3, backoff: {type: 'exponential', delay: 5000}, removeOnComplete: 1000, removeOnFail: 5000})`.
6. If step 5 throws (Redis down), still return `202`. The submission is already stored, and the **reaper** will enqueue it. The failure is logged at warn level.
7. Respond `202 {id, state: 'QUEUED', attempt: 1}`.

> MongoDB is written first, then Redis. MongoDB is the source of truth, and a lost enqueue can be recovered from it. A job referring to a submission that doesn't exist could not be.

### B. Execution worker: evaluate

1. **Claim.** This makes it safe if a job is delivered twice.
   ```js
   findOneAndUpdate(
     { _id, currentAttempt: attempt, $or: [{ state: 'QUEUED' }, { state: 'RUNNING', 'lease.expiresAt': { $lt: now } }] },
     { state: 'RUNNING', lease: { workerId, expiresAt: now + 120s } })
   ```
   If nothing matches:
   - `state=COMPLETED` or `INTERNAL_ERROR` for this attempt, or a higher attempt exists → the job is a duplicate or stale; **ack and exit**.
   - RUNNING with a live lease → another worker has it; ack and exit.
2. **Load:** source code and the test cases of the pinned version: PUBLIC first, then HIDDEN, each in the version's order. Only the `input` field is sent into the sandbox.
3. **Execute** through the `Executor` (see execution-security.md). While running, the lease is extended every 30 s.
4. **Judge** (in the worker, outside the sandbox):
   - **Compile failure** → `COMPILATION_ERROR`, with tests `0/total`.
   - **Otherwise, per test:**
     - `oomKilled` or peak memory > limit → MLE.
     - CPU time > limit, or wall time > wall limit → TLE.
     - Non-zero exit code or killed by a signal → RE.
     - Output doesn't match the expected output → WA.
     - Otherwise → pass.
   - **Overall verdict** = ACCEPTED if every test passed. If not, it's the first failing test's verdict, in test order.
   - **Execution doesn't stop at the first failure:** all tests run, so `testsPassed` is meaningful. There is an overall wall-time budget of 60 s; tests left unrun when it runs out count as failed with TLE.
5. **Persist the evaluation:** `insertOne` with the unique key `(submissionId, attempt)`.
   - Duplicate-key error → a previous run already persisted it. Load that one and continue to step 6. This is how a crash between steps 5 and 6 is recovered.
6. **Finalize the submission:**
   ```js
   updateOne({ _id, currentAttempt: attempt },
     { state: 'COMPLETED', lease: null, latestEvaluationId, latestVerdict, latestScore, latestTestsPassed, latestTestsTotal })
   ```
7. **Trigger evidence:**
   - `evidenceQueue.add('recompute-student', {studentId, trigger: {type: 'EVALUATION', refId: evaluationId}})`
   - then `updateOne({_id}, {evidenceEnqueuedAt: now})`.

### C. Infrastructure failure path

**Infrastructure errors are:**
- the Docker daemon is unreachable
- the image is missing
- a container can't be created or started
- the runner reports an internal fault
- the worker can't read from MongoDB
- unexpected exceptions in the worker

The processor **throws** on these. BullMQ retries 3 times with exponential backoff (5 s, 10 s, 20 s), and the submission goes back to `QUEUED`.

**On the final failed attempt** (the BullMQ `failed` event with `attemptsMade === attempts`), the worker:
1. Inserts an evaluation with `verdict=INTERNAL_ERROR`, `countable=false`, and `infra.errorCode`.
2. Sets the submission to `state=INTERNAL_ERROR`.
3. Does **not** trigger evidence; there is nothing countable.
4. Records the failure for the admin monitor.

The student sees: *"We couldn't grade this submission due to a platform issue. It does not count against you."*, with a **Retry** button.

**Never an infrastructure error:** compile errors, timeouts, crashes, or memory exhaustion caused by the student's code. These are student verdicts.

### D. Retry, requeue, regrade

| Action | Who | Allowed when | Effect |
|---|---|---|---|
| Retry | student | `INTERNAL_ERROR` | `currentAttempt += 1` (conditional update on the old attempt), `state=QUEUED`, enqueue `eval:<id>:<n>` with reason RETRY. Counts toward the rate limit |
| Requeue | admin | `INTERNAL_ERROR`, or RUNNING with an expired lease | Same as retry, with an audit record |
| Regrade | admin | A new version corrects the tests (which version a regrade judges against is decided in Phase 13) | For each target submission: `currentAttempt += 1`, `state=QUEUED`, low-priority job with reason REGRADE. The new evaluation replaces the old one *for evidence*, because evidence uses the latest countable evaluation per submission. The old evaluation stays in history |

During a regrade the submission shows "Re-evaluating". Its last completed verdict stays visible.

## 3. Recovery sweeps (maintenance queue, jobs worker)

| Sweep | Every | Finds | Action |
|---|---|---|---|
| `reap-stuck` (queued) | 60 s | `state=QUEUED`, `enqueuedAt < now-2m` | Re-add `eval:<id>:<attempt>`. Duplicates are harmless: BullMQ ignores a jobId that already exists, and the claim step protects against double runs |
| `reap-stuck` (running) | 60 s | `state=RUNNING`, `lease.expiresAt < now` | Re-add job (the claim step allows taking over an expired lease) |
| `reconcile-evidence` | 5 min | `state=COMPLETED`, `evidenceEnqueuedAt=null`, `updatedAt < now-1m` | Enqueue `recompute-student` |
| `sweep-containers` | 5 min | Execution role: containers labeled `proofwork.sandbox=1` older than 2× max wall time | Force-remove them. This runs inside the execution worker, which owns Docker access |

## 4. Status polling (frontend)

`GET /api/submissions/:id/status` → `{state, verdict, attempt}`.

The delay starts at 1000 ms, multiplies by 1.5 each time and is capped at 5000 ms. Polling stops:
- on `COMPLETED` or `INTERNAL_ERROR`, then the page fetches the full detail
- after 2 minutes, showing "Still evaluating, check Submissions later"
- while the browser tab is hidden

## 5. What each party sees

| Data | Student (owner) | Employer | Admin |
|---|---|---|---|
| Source code | yes | **no** | yes (audited) |
| Public test input/output, own stdout preview | yes | no | yes |
| Hidden test input/expected output | **no** | **no** | yes |
| Hidden results | count passed/total + overall verdict | aggregated into evidence only | per-test |
| Compile output | yes (truncated) | no | yes |
| Infrastructure diagnostics | generic message | no | yes |

## 6. Idempotency summary

| Hazard | Guard |
|---|---|
| Job enqueued twice | jobId `eval:<id>:<attempt>` + atomic claim |
| Worker crash mid-run | lease expiry → reaper → re-claim |
| Crash after evaluation insert | unique `(submissionId, attempt)` → load existing → finalize |
| Stale job after retry or regrade | the claim matches only `currentAttempt` |
| Evidence enqueue lost | `evidenceEnqueuedAt` + reconcile sweep |
| Evidence job runs twice or concurrently | full recalculation + `basedOnSeq` write guard (evidence-rules §6) |
