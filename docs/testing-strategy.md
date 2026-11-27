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
| End-to-end | **Playwright** (`e2e/`) against the real local stack. From Phase 7 it uses `FakeExecutor` by default, and Docker in the `e2e:docker` profile |
| Sandbox security | Vitest suite in `worker/test/attacks/`, run against the real `DockerExecutor` |
| Lint / format | ESLint + Prettier (`npm run lint`, `npm run format:check`). A pre-commit hook (lint-staged) is planned, not yet added |
| Frontend HTTP | A fake backend (`frontend/src/test/fakeBackend.js`) replaces only the axios transport, so the real client (interceptors, CSRF, refresh) and real pages run in tests |

## 2. Test levels

| Level | Scope | Examples |
|---|---|---|
| Unit: pure logic | `shared/evidence`, verdict mapping, output comparison, cursor encoding, effective-skill resolution, serializers | every worked example in evidence-rules §7; comparison edge cases (CRLF, trailing spaces, empty output) |
| Unit: services | services with an in-memory replica set | last-owner invariant, claim uniqueness, evidence seq guard under simulated races |
| API integration | routes → database | auth flows, role/resource authorization, validation errors, response format, pagination |
| Queue / worker | API enqueue → worker processor → database, with `FakeExecutor` | duplicate jobs, crash between insert and finalize, lease expiry, retries → INTERNAL_ERROR, reaper |
| Execution | `DockerExecutor` with real g++ | AC / WA / CE / TLE / RE / MLE programs; attack corpus |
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
| 8 | Infrastructure failures handled separately | worker (Docker unavailable → retries → INTERNAL_ERROR, `countable=false`, evidence unchanged) |
| 9 | Evidence updated | worker → evidence integration |
| 10 | Employer searches candidates | API (filters, pagination, index usage via `explain()`) + E2E |
| 11 | Employer inspects evidence | API + E2E |
| 12 | Unauthorized users blocked | API: a matrix test that runs every route against every role and state (anonymous, unverified, wrong role, pending org, other org, suspended) |
| 13 | Repeated jobs don't inflate evidence | worker + evidence unit |
| 14 | Hidden test cases stay private | API: a **leak test** that seeds hidden tests with unique marker strings, then crawls every student and employer endpoint and fails if any marker appears in a response |

Additional must-have tests:
- Submissions can't be changed (the update guard).
- Turning discoverability off removes the candidate from search immediately.
- Employer responses never contain an `email` or `sourceCode` key (serializer snapshot tests).
- CSRF: unsafe requests without the header fail.
- Refresh-token reuse revokes the token family.
- Rate limits return 429 with `Retry-After`.
- Seq guard: two concurrent recalculations, and the later one wins.

## 4. E2E journeys (Playwright)

**Implemented in Phase 3** (`e2e/tests/auth.spec.js`, 10 journeys):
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

Emails are read from the worker's console-transport output.

**Planned for later phases:**


1. Register as a student → verify email (link read from the console-transport log captured in the test) → complete profile → claim C++ → opt in to discovery.
2. Solve an easy challenge → status polling → ACCEPTED → evidence dashboard shows the change.
3. Submit a WA then an AC on the same challenge → unique counts unchanged after the WA.
4. Register as an employer → create an organization → (admin approves through the API) → search for C++ + DSA → open the candidate → see the evidence explanation → save → add a note → compare 2 candidates.
5. Pending-organization employer → discovery is locked.

## 5. Running tests

```text
npm test                    # unit tests, all workspaces. No Docker needed (in-memory MongoDB 7.0.48, fakes)
npm run test:integration    # needs: docker compose --profile test up -d redis-test  (real Redis/BullMQ)
npm run test:e2e            # needs: npm run infra:up  (Playwright starts API :4100, frontend :5174, worker;
                            #   uses database proofwork_e2e + Redis db 1, never development data)
npm run test:exec           # Phase 8: DockerExecutor + attack corpus (needs Docker and the sandbox image)
npm run test:exec -- --runtime=runsc   # Linux/gVisor only, required before launch
```

The tests in `test:exec` are tagged `requires-docker` and are skipped (with a clear message) when Docker isn't available. A skipped run never counts as a pass in phase sign-off.

## 6. Coverage targets

- `packages/shared/evidence`: 100 % branches.
- Auth, policies, submission and evaluation services: ≥ 90 % lines.
- Coverage elsewhere is reported but not enforced. Scenario coverage (§3) matters more than the percentage.
