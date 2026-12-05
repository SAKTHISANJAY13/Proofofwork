# Testing Strategy

Tests are written together with each module. Each phase's exit criteria in [roadmap.md](roadmap.md) list the tests it must ship.

## 1. Tools

| Purpose | Tool |
|---|---|
| Test runner (all workspaces) | **Vitest** |
| HTTP integration | **Supertest** against `app.js` (no listening port) |
| MongoDB in tests | **mongodb-memory-server** `MongoMemoryReplSet` (transactions work) |
| Redis / BullMQ in tests | Real Redis from `docker compose` (`redis-test` on port 6380). BullMQ is not mocked |
| Frontend components | **React Testing Library** + jsdom |
| End-to-end | **Playwright** (`e2e/`) against the real local stack. `test:e2e`: no sandbox, so submissions stay queued and failed ones are prepared in the E2E database. `test:e2e:exec`: the grading journeys with the real sandbox. No stand-in executor |
| Sandbox and execution | Vitest project `exec` (`worker/test/exec/`, programs in `worker/test/attacks/`) against the real sandbox VM. Adapter tests with a fake Docker daemon (`worker/src/sandbox/sandbox.test.js`) prove nothing about isolation |
| Lint / format | ESLint + Prettier (`npm run lint`, `npm run format:check`). A pre-commit hook (lint-staged) is planned, not yet added |
| Frontend HTTP | A fake backend (`frontend/src/test/fakeBackend.js`) replaces only the axios transport, so the real client (interceptors, CSRF, refresh) and real pages run in tests. `studentBackend.js`, `organizationBackend.js` and `challengeBackend.js` and `submissionBackend.js` add stateful fakes of those APIs |
| Client/server parity | `rules.parity.test.js` in `features/students/`, `features/organizations/`, `features/admin/challenges/` and `features/submissions/` imports the server's rules, constants and serializers, and fails if the client copies (or the fake backend's response fields) drift |
| Forced race orders | `backend/src/test/interleave.js` pauses one transaction at a chosen step while another runs, so a dangerous order happens every time instead of by luck |

## 2. Test levels

| Level | Scope | Examples |
|---|---|---|
| Unit: pure logic | `shared/evidence`, verdict mapping, output comparison, cursor encoding, effective-skill resolution, serializers | the status table and examples in evidence-rules §4 and §7; comparison edge cases (CRLF, trailing spaces, empty output) |
| Unit: services | services with an in-memory replica set | last-owner invariant, claim uniqueness, evidence recalculation under forced races |
| API integration | routes → database | auth flows, role/resource authorization, validation errors, response format, pagination |
| Queue / worker | API delivery → real BullMQ → coordinator → database, with scripted handlers or a scripted sandbox that exist only in `worker/src/test/` | duplicate and dead jobs, Redis outage and data loss, lease expiry, shutdown, faults and claim limits, sandbox outage, concurrent sweeps and workers |
| Execution | the real sandbox with GNU g++ | every verdict; limits; attack programs; cleanup; Docker stopped; a killed worker |
| E2E | browser | important journeys (§4) |

## 3. Required scenarios (from the spec) → where they're tested

| # | Scenario | Level |
|---|---|---|
| 1 | Student registers | API + E2E |
| 2 | Student claims a skill | API + E2E |
| 3 | Student browses challenges | API + E2E |
| 4 | Student submits valid code | API + worker + E2E |
| 5 | Code is accepted | execution + E2E |
| 6 | Incorrect code gets the correct verdict (WA/TLE/RE/MLE) | execution |
| 7 | Compilation errors handled | execution + API (output shown, sanitized) |
| 8 | Infrastructure failures handled separately | worker + exec (Docker stopped → no claim or no fault; faults on a working sandbox → INTERNAL_ERROR with no verdict and no evaluation) |
| 9 | Evidence updated | worker → evidence integration |
| 10 | Employer searches candidates | API (filters, pagination, index usage via `explain()`) + E2E |
| 11 | Employer inspects evidence | API + E2E |
| 12 | Unauthorized users blocked | API: a matrix test that runs every route against every role and state (anonymous, unverified, wrong role, pending org, other org, suspended) |
| 13 | Repeated jobs don't inflate evidence | worker + evidence unit |
| 14 | Hidden test cases stay private | API: the **leak test** (`hiddenData.leak.test.js`, since Phase 6) plants unique markers in hidden tests, reference solutions, drafts, replaced and archived versions, then calls challenge and account endpoints as every kind of caller and fails if a marker reaches a response or a log. Each later student or employer endpoint is added to it. E2E: no response to a non-admin holds a marker |

Additional must-have tests:
- Submissions can't be changed (the update guard).
- Code runs only in the sandbox: no runtime code starts processes or evaluates code, only `worker/src/sandbox/` talks to Docker, the API imports nothing of the worker (`worker/src/noExecution.test.js`).
- Turning discoverability off removes the candidate from search immediately.
- Employer responses never contain an `email` or `sourceCode` key (serializer snapshot tests).
- CSRF: unsafe requests without the header fail.
- Refresh-token reuse revokes the token family.
- Rate limits return 429 with `Retry-After`.
- Seq guard: two concurrent recalculations, and the later one wins.

## 4. E2E journeys (Playwright)

The setup drops the `proofwork_e2e` database, rebuilds its indexes, seeds the skill taxonomy and starts the worker. Emails are read from the worker's console-transport output.

**Authentication** (`e2e/tests/auth.spec.js`, 10 journeys):
- register → verify via the emailed link → sign in → session survives a reload → sign out
- a duplicate registration looks identical
- a protected page → sign in → back to that page (`?next`)
- real API error messages
- forgot → reset → other sessions end
- change password signs out other devices only
- sign-out in one tab reaches the other tabs
- the employer role guard
- account deletion
- the unverified-email banner + resend

**Profiles and skills** (`e2e/tests/profile.spec.js`, 3 journeys):
- complete the profile → claim three skills → turn discoverability on → create and copy a public link → open it in a signed-out browser (token only in the header, address bar cleared) → replace it (old one dies) → revoke it → remove a claim
- unsaved changes are protected; link validation matches the server
- an unverified student can't share; an employer can't open student pages

**Organizations** (`e2e/tests/organizations.spec.js`, 3 journeys and a coverage check; admins are created with the CLI script):
- review lifecycle: form validation → pending → rejected with a reason → edit and resubmit → an approval of a changed version is refused → approve → locked fields (page and API) → suspend → reactivate → the queue's second page
- invitations and membership: replace and cancel (old links die) → another account is refused → the invitee registers, verifies and joins (token never in a request URL or storage) → recruiter limits (page and API) → role changes → the only owner can't leave or delete → removal ends access
- account deletion: a co-owner deletes and the organization stays → the only member deletes and it goes → the database keeps the audit events without reasons or identities
- every organization endpoint the app uses answered successfully against the real API

**Challenges** (`e2e/tests/challenges.spec.js`, 6 journeys and 2 checks; run in order):
- an administrator writes a draft, adds, loads from a file, edits, removes and reorders test cases (keyboard), publishes and reads version 1
- a student searches, filters by difficulty and topics, and reads a challenge: examples in order, limits, language
- a new version: a second tab's save keeps both edits; students see version 1 until version 2 is published; both versions stay byte-identical in the database, also after a discarded draft
- authorization: anonymous, student and employer are refused on admin pages and APIs; drafts are `404`; CSRF and a stale revision are refused
- archiving closes the challenge to students (page and `410`) and keeps every version; a never-published challenge is deleted
- the content loader adds the demo challenges once
- checks: nothing hidden reached anyone but an administrator; every challenge endpoint the app uses answered successfully

**Submissions** (`e2e/tests/submissions.spec.js`, 12 journeys and 1 check; run in order):
- an unverified student is refused, verifies and gets the editor
- submit → stored, queued, honestly reported; the job holds only the id; nothing in browser storage
- a second submission stays separate; history and its filter
- unsent code survives signing in again and is lost on reload
- a version published meanwhile gives `CHALLENGE_UPDATED` and is never submitted against silently; the old version stays readable
- an open page follows a status change; retry creates a new submission and leaves the original
- archiving keeps history and the pinned version and allows a retry
- jobs deleted from Redis are delivered again from the database
- the five-a-minute limit
- 390 px and 360 px, and keyboard use
- other students, employers, administrators and anonymous callers can't reach submissions or code
- account deletion removes them, and sweeps bring nothing back
- check: nothing hidden or private reached anyone else, Redis or the worker log

A Redis outage isn't part of E2E, because the Redis there is the developer's: it is covered by integration tests.

**Evidence** (`e2e/tests/evidence.spec.js`, part of `test:e2e:exec`, 5 journeys): claim, grade, Partially demonstrated, a repeat, a fourth challenge, employer discovery and hiding, archive warning and recalculation, deletion.

**Evaluation** (`e2e/tests/evaluation.spec.js`, `npm run test:e2e:exec`, 11 journeys; run in order): an administrator asks for a check and sees it pass; each of the six verdicts, followed live by the open page; results after a reload; history; 390 px; a broken reference solution keeps submissions queued and shows why; no hidden data, code or sandbox detail reaches a student or the worker log; account deletion removes results. Set `E2E_SHOTS=<folder>` to keep screenshots.

**Dashboard** (Phase 10). `e2e/tests/dashboard.spec.js` (`test:e2e`, no sandbox, 2 journeys): an empty account, navigation, a link to a profile section, a claim, a submission shown as queued, 390 px, links to a submission and a skill. `evidence.spec.js` checks the dashboard after real grading. Below the browser level: `totals` in `modules/evidence/evidence.test.js` (including repeats and a challenge counting for several skills), and every state and next-step rule in `features/dashboard/dashboard.test.jsx`.

**Employer discovery** (Phase 11). `e2e/tests/candidates.spec.js` (`test:e2e`, no sandbox, 2 journeys): filters, a result, the candidate page, back to the same search, hiding, 390 px, and students and anonymous callers refused. Its evidence row is written straight into the E2E database; `evidence.spec.js` covers real grading. Below the browser level: filter, paging, stale-response and error states in `features/candidates/candidates.flows.test.jsx`; requirements and index use in `modules/candidates/candidates.test.js`.

**Shortlist and comparison** (Phase 12). `e2e/tests/shortlist.spec.js` (`test:e2e`, no sandbox, 2 journeys): save from discovery, add and edit a note, compare two, back with the selection kept, remove, 390 px; another organization, a student and an anonymous caller are refused; a candidate who hides is no longer named. Below the browser level: roles, isolation, forced races and deletion in `modules/candidates/shortlist.test.js`, the deletion tests and the leak test; states, notes, selection limits and the matrix in `features/shortlist/shortlist.flows.test.jsx`.

Journey 1 (a graded submission → the dashboard shows the change) is covered by `evidence.spec.js`. Journey 2 (a wrong answer, then an accepted one, on the same challenge → unique counts unchanged) is covered by `evidence.test.js`, not end to end: `evidence.spec.js` only repeats an accepted solution.

Journey 3 (search → candidate evidence → save → note → compare) is covered across `candidates.spec.js` and `shortlist.spec.js`.

**Planned for later phases:**

4. Pending-organization employer → discovery is locked (covered by API and frontend tests, not end to end).

## 4a. Guarantees with dedicated tests (implemented)

| Guarantee | Where |
|---|---|
| Every route × every kind of caller | `backend/src/test/authzMatrix.test.js` |
| Account deletion leaves nothing behind; a failed step rolls everything back | `modules/users/accountDeletion.test.js` |
| The 30-claim limit under concurrency; counter equals records; rollback; deletion racing writes | `modules/students/claimConcurrency.test.js` |
| No claim commits after a skill's retirement (forced and unforced races, checked against commit order); many students claiming one skill | `modules/students/claimRetirement.test.js` |
| Public profile exposes only listed fields; uniform 404; token never logged; proxy trust | `modules/students/publicProfile.test.js` |
| Public-profile rate limit across instances and with Redis down | `backend/src/test/publicRateLimit.int.test.js` |
| The page sends the token only in the header and clears the address bar | `features/publicProfile/publicProfile.test.jsx` |
| Every organization route × every relationship to the organization; refusals change nothing | `backend/src/test/organizationMatrix.test.js` |
| An organization always keeps an owner; invitations and membership under concurrency | `modules/organizations/membershipConcurrency.test.js`, `modules/organizations/review.test.js` |
| Account deletion and organization data, including under races | `modules/users/organizationDeletion.test.js`, `invitationDeletionRaces.test.js`, `organizationAuditRetention.test.js` |
| Authentication writes against account deletion and password changes, both orders; a change or reset committing first cancels the deletion (R7); only one of two overlapping deletions succeeds (P5-17) | `modules/auth/authDeletionRaces.test.js` |
| Invitation tokens never logged or stored plain | `modules/organizations/invites.test.js`, `backend/src/test/organizationRedis.int.test.js`, `features/invites/invites.flows.test.jsx` |
| Email jobs for deleted accounts are dropped; the lookup/send window | `worker/src/processors/email.test.js` |
| Published challenge versions and test records can't be changed; later versions leave earlier ones byte for byte | `backend/src/test/challengeModels.test.js`, `modules/challenges/lifecycle.test.js` |
| Admin challenge writes in forced orders; publishing against skill retirement | `modules/challenges/concurrency.test.js` |
| Hidden data reaches no one but administrators, in responses or logs | `modules/challenges/hiddenData.leak.test.js`, `e2e/tests/challenges.spec.js` |
| Content loading is repeatable, all-or-nothing on invalid files, never overwrites work, and can be recovered after an interruption | `modules/challenges/contentLoader.test.js` |
| Explorer queries use indexes (`explain()`); the read limit, also across instances and with Redis down | `modules/challenges/studentApi.test.js`, `backend/src/test/challengeRateLimit.int.test.js` |
| Submission transitions, immutability, claim limits and unique indexes | `backend/src/test/submissionTransitions.test.js`, `submissionModels.test.js` |
| Submitting and retrying against archive, publish, account deletion and each other, in forced orders | `modules/submissions/submissions.races.test.js`, `modules/users/submissionDeletionRaces.test.js` |
| Source code only to its owner; never in logs or errors | `modules/submissions/submissions.test.js`, `modules/challenges/hiddenData.leak.test.js` |
| An archive overlapping a submission: accepted, pinned, committed after the archive, with no challenge write | `modules/submissions/submissions.races.test.js` |
| The email queue recovers from Redis dropping, without a restart or a duplicate | `backend/src/lib/emailQueue.int.test.js` |
| Submission limits across instances, per day, and with Redis down | `backend/src/test/submissionRateLimit.int.test.js` |
| Delivery and recovery through real Redis: outage (also during queue set-up), data loss, dead jobs, concurrent sweeps, restart | `backend/src/lib/submissionQueue.int.test.js`, `worker/src/submissions/sweeper.int.test.js` |
| Claims, faults, leases, late workers, shutdown | `worker/src/processors/evaluation.test.js`, `evaluation.int.test.js` |
| A result and `COMPLETED` are written together, once, by the lease holder | `backend/src/test/evaluationModels.test.js`, `worker/src/evaluation/evaluator.test.js` |
| Deletion racing a result being stored, in forced orders | `modules/users/submissionDeletionRaces.test.js` |
| Verdict order, comparison rules, compiler-message filtering, the second-run memory rule | `worker/src/execution/*.test.js`, `worker/src/evaluation/compare.test.js`, `judge.test.js` |
| Sandbox outage uses no claim; unvalidated versions wait; one result from two workers | `worker/src/evaluation/runtime.int.test.js`, `health.test.js` |
| Isolation, limits, runner protection, cleanup on the real VM | `worker/test/exec/` |
| Real grading end to end: every verdict, Docker stopped, a worker killed mid-run, nothing private in Redis or logs | `worker/test/exec/worker.exec.test.js` |
| Only validated versions are graded; the one change a published version allows | `modules/challenges/validation.test.js`, `challengeModels.test.js`, `worker/src/validation/validation.test.js` |
| Students see no hidden test details, measurements, ids or machine details | `modules/submissions/submissions.test.js`, `hiddenData.leak.test.js` |
| Development indexes are built, never dropped | `backend/src/config/db.test.js` |
| Unsubmitted code stays in memory; polling behaviour | `features/submissions/submissions.flows.test.jsx`, `useSubmissionPolling.test.jsx` |
| Challenge text never runs or fetches anything | `features/challenges/challenges.flows.test.jsx` |
| A page that fails to download shows the error page, which can reload | `app/lazyPages.test.jsx` |

### Phase 13 guarantees

| Guarantee | Tests |
|---|---|
| Only administrators reach any admin endpoint | `test/authzMatrix.test.js` |
| Suspension ends access, including against writes in flight; administrators can't be suspended | `modules/admin/admin.test.js` |
| Allow-listed account and audit fields; reasons redacted on deletion; searches not logged | `modules/admin/admin.test.js`, `modules/users/accountDeletion.test.js` |
| Unknown is never shown as zero; heartbeats carry only the agreed fields | `modules/admin/operations.test.js`, `lib/operationsProbe.int.test.js`, `worker/src/heartbeat/*.test.js`, `features/admin/console.flows.test.jsx` |
| One rebuild at a time, resumable, counted once | `modules/evidence/admin.test.js` |
| The admin journey on the real stack, without a sandbox | `e2e/tests/admin.spec.js` |

Not covered end to end: a heartbeat reporting `ready` or `unavailable` from the real sandbox.

### Phase 14 guarantees

The AI provider is always faked (`test/aiProvider.js`, or a stubbed `fetch` for the adapter). No test calls a real one, and the end-to-end API runs with AI off.

| Guarantee | Tests |
|---|---|
| Only open, unpassed challenges are suggested; no results is shown as unknown | `modules/insights/insights.test.js` |
| Nothing is sent without consent; identity, profile, code and ids are never sent; logs hold no text | `modules/insights/generation.test.js` |
| Bad answers store nothing; limits, daily cap, one call at a time, withdrawal, suspension or deletion mid-call; staleness | `modules/insights/generation.test.js` |
| Fixed address and key, bounded retries and time, refusals rejected | `modules/insights/provider/anthropic.test.js` |
| Access and deletion | `authzMatrix.test.js`, `accountDeletion.test.js`, `hiddenData.leak.test.js` (GET only) |
| Page states, and AI text rendered as text | `features/insights/insights.test.jsx`, `e2e/tests/insights.spec.js` |

Not covered: a real model's answers, their quality or real token use.

## 5. Running tests

`npm run ci` runs what CI runs (`scripts/ci.mjs`): lint, format, unit, integration (needs redis-test), frontend build and `npm audit` (needs the npm registry). `npm run ci -- e2e` adds the end-to-end journeys, and `npm run ci -- all` runs both sets. Each check ends listed as PASS, FAIL or NOT RUN; one that was selected and can't run is a failure.

`.github/workflows/ci.yml` calls the same script on pushes to `main` and on pull requests, on `ubuntu-22.04`, with no secrets and no deployment. It does **not** run `sandbox:verify`, `test:exec` or `test:e2e:exec`: they need the gVisor VM and stay a local step. Keep a laptop awake during a run (`caffeinate -i npm run ci -- all` on macOS), or tests time out.

```text
npm test                    # unit tests, all workspaces. No Docker needed (in-memory MongoDB 7.0.48, fakes)
npm run test:integration    # needs: docker compose --profile test up -d redis-test  (real Redis/BullMQ)
npm run test:e2e            # needs: backend/.env and worker/.env (npm run setup:env), npm run infra:up,
                            #   and once: npx playwright install chromium
                            #   Starts API :4100, frontend :5174 and a worker; uses database
                            #   proofwork_e2e + Redis db 1, never development data
npm run test:exec           # the real sandbox: npm run sandbox:up && npm run sandbox:build,
                            #   and redis-test running. Same suite as npm run sandbox:verify;
                            #   it stops and starts Docker inside the sandbox VM
npm run test:e2e:exec       # grading journeys in the browser; needs the sandbox as above
```

Integration test files run one at a time, because they share one Redis and clear it. The E2E frontend can run while your own dev server is up.

The tests in `test:exec` and `test:e2e:exec` **fail** without the sandbox; they are never skipped, and they aren't part of `npm test`.

`npm run test:scripts` tests the backup tool (`scripts/backup/`) with stand-in database tools; the rehearsal against a real MongoDB is manual (backup-recovery.md §3).

## 6. Coverage targets

- `packages/shared/evidence`: every row of the status table. Branch coverage is not measured: no coverage tool is installed.
- Auth, policies, submission and evaluation services: ≥ 90 % lines.
- Coverage elsewhere is reported but not enforced. Scenario coverage (§3) matters more than the percentage.
