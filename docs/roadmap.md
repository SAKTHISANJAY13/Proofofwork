# Implementation Roadmap

Every phase follows the module workflow: understand → architecture → plan → **your approval** → implement → explain → verify → summarize. No phase starts without approval, and no git commit or push happens without your explicit instruction.

## Dependency graph

```mermaid
flowchart TD
  P1[1 Product & architecture docs ✅] --> P2[2 Foundation]
  P2 --> P3[3 Auth]
  P3 --> P4[4 Student profile & skills ✅]
  P3 --> P5[5 Organizations ✅]
  P4 --> P6[6 Challenges]
  P6 --> P7[7 Submissions + queue<br/>FakeExecutor]
  P7 --> P8[8 Docker execution]
  P7 --> P9[9 Evidence engine]
  P8 --> P10
  P9 --> P10[10 Student dashboard]
  P5 --> P11[11 Discovery]
  P9 --> P11
  P11 --> P12[12 Compare, shortlist, notes]
  P6 --> P13[13 Admin UI]
  P8 --> P13
  P12 --> P14[14 Quality & deployment]
  P13 --> P14
```

Phases 8 and 9 can be done in either order, because Phase 7 provides `FakeExecutor`. Phase 5 can run alongside Phases 4 and 6.

## Phases

### Phase 1 — Product & architecture ✅
The documents in `docs/`. **Exit:** you approve these documents, including the remaining decisions in open-decisions.md.

### Phase 2 — Repository & foundation ✅
- `git init`; npm workspaces (`frontend`, `backend`, `worker`; `packages/shared` follows in Phase 3); Node 26 (`.nvmrc`).
- `docker-compose.yml`: mongo (replica set) + redis + redis-test.
- One `.env.example` per app, `.gitignore`, ESLint + Prettier, Vitest in every workspace, lint-staged.
- Backend skeleton: `app.js`/`server.js`, env validation, logger, requestId, error handler, response helpers, health endpoints.
- Worker skeleton: role-based start-up, BullMQ connection, graceful shutdown.
- Frontend skeleton: Vite + Tailwind with design tokens, router, layouts, axios instance, base components (Button, Input, Badge, EmptyState, ErrorState, Skeleton).
- `README.md` (setup), `CLAUDE.md` (working rules for future sessions).
- **Exit:** `docker compose up` + `npm run dev` start all three apps; `/api/health/ready` is green; `npm test` and `npm run lint` pass.
- **Not done:** the lint-staged pre-commit hook (it wasn't in the approved Phase 2 plan). It can be added once commits begin.

### Phase 3 — Authentication & authorization ✅
- Models: users, sessions, authTokens. Argon2id. Register, login, logout, refresh rotation, `/me`, verify email, forgot/reset/change password.
- CSRF, rate limiting (Redis), `authenticate`/`requireRole`/`requireVerified`, policy helpers.
- Email queue + console transport (the jobs-worker email processor).
- `admin:create` script.
- Frontend: login, register, verify, forgot/reset pages, AuthProvider, refresh interceptor, route guards.
- **Exit:** auth integration tests (including refresh reuse, CSRF, rate limits, suspension); the authorization matrix test framework exists.
- **Delivered:**
  - `packages/shared`; sessions and refresh tokens as two collections, with atomic rotation and a 10 s grace window.
  - Registration that never reveals whether an email exists.
  - Email jobs carrying encrypted tokens; account deletion as a hard delete with a list of steps later modules extend.
  - Frontend: one HTTP client, refresh coordinated across tabs, guards, security settings.
  - A Playwright E2E suite against the real stack.
- **Moved out of Phase 3:** suspension *tooling* (admin endpoints) is Phase 13. Suspension *enforcement* (login, refresh and every request) is implemented and tested.

### Phase 4 — Student profiles & skills ✅
- **Delivered:**
  - `skills`, `studentProfiles`, `studentSkills`; the R1 taxonomy (20 skills) with an idempotent seed.
  - Skill search and categories; own profile, completion checklist, discoverability, up to 30 claims (transactional counter), account deletion extended.
  - Public profile links: hashed, revocable tokens; `GET /api/public/profile` with `X-Profile-Token`.
  - Frontend: student home, profile with per-section editing, skill picker, visibility and link controls, public page at `/p`.
- **Changed from the original outline:** no onboarding wizard (P4-10); the public link is a hashed token rather than a stored slug.
- **Left for later phases:** evidence-recalculation triggers on claims (Phase 9); search-index removal when discoverability is turned off (Phase 11); skill management UI (Phase 13).

### Phase 5 — Organizations ✅
- **Delivered:**
  - `organizations`, `organizationMembers` (one per employer), `organizationInvites`; audit entries for every organization event.
  - Create, edit and resubmit; admin approve, reject, suspend and reactivate; roles, removal and leaving, with an owner always remaining; single-use email invitations.
  - Account deletion extended (membership, last-owner check, reference and audit cleanup); the authorization matrices.
  - `requireActiveOrg`, ready for candidate data.
  - Frontend: employer pages, `/invite`, the admin review page.
  - Authentication writes hardened against account deletion and password changes (P5-16).
  - Organization end-to-end journeys.
- **Changed from the original outline:** a small admin review page and signed-cursor pagination were pulled forward from Phase 13 (P5-2); rejection and suspension were added (P5-1, P5-3).
- **Left for later phases:** discovery and shortlist access behind `requireActiveOrg` (Phases 11–12); clearing `authorId` on notes when an account is deleted (Phase 12); the rest of the admin UI (Phase 13).

### Phase 6 — Challenge management
- challenges, challengeTestCases (separate, hidden fields `select:false`); admin CRUD API; publish/archive; seed of 20 original challenges + reference solutions (written in reviewable batches).
- Student explorer + detail page (Markdown, sanitized).
- **Exit:** the hidden-test **leak test** is in place and passing; explorer filters tested.

### Phase 7 — Submissions & queue
- submissions (immutability guard), evaluations model, `POST /submissions` (rate limit, kill switch), status and detail endpoints, retry.
- Evaluation queue, claim/lease, idempotent persistence, retries → INTERNAL_ERROR, reaper sweeps, **FakeExecutor**.
- Frontend: Monaco editor (C++), submit, polling hook, result panel, submission history and detail.
- **Exit:** queue/worker tests covering duplicates, crashes, lease expiry and infrastructure-failure paths.

### Phase 8 — Docker code execution
- Sandbox Dockerfile + `runner` (C), DockerExecutor, compile/run/judge, output comparison, container sweeper.
- Admin validation endpoint (reference solution → `referenceValidatedAt`).
- Attack corpus.
- **Exit:** `npm run test:exec` passes locally with every attack contained; verdict tests for AC/WA/CE/TLE/RE/MLE.

### Phase 9 — Skill evidence engine
- `shared/evidence` pure engine + rules v1; recompute processor with the seq guard + transaction; events; candidateSearchIndex rebuild; triggers from evaluation, claims, retag and coverage; backfill job.
- Adds `evidenceSeq` / `evidenceAppliedSeq` to `studentProfiles` and the recalculation hooks to claim and removal.
- **Exit:** every worked example in evidence-rules §7 as a unit test; concurrency/idempotency tests; 100 % branch coverage on the engine.

### Phase 10 — Student dashboard & evidence UI
- Dashboard, evidence dashboard grouped by status, skill evidence detail (rule progress, contributions, history, disclaimer, stale label).
- **Exit:** E2E journeys 1–3.

### Phase 11 — Employer discovery
- `/candidates` search (filters, sort, signed cursor), candidate profile, candidate skill evidence (employer serializer).
- Removes a student's search-index entry in the same request that turns discoverability off; filters use `studentProfiles.educationKeys`.
- Frontend: discovery with filters in the URL, results table, candidate pages.
- **Exit:** `explain()` confirms index use; privacy tests (no email or source code; hiding takes effect immediately).

### Phase 12 — Compare, shortlist, notes
- Compare (≤ 4), saved candidates, notes (organization-scoped).
- **Exit:** E2E journey 4.

### Phase 13 — Admin
- Admin UI: stats, users, skills, challenge editor + test cases, retag (retroactive), regrade, evaluation monitor, requeue, backfill, audit log. (Organization review was built in Phase 5.)
- User suspension must handle an organization whose owners are all suspended: nobody else can manage it.
- **Exit:** admin authorization tests; audit records for every sensitive action.

### Phase 14 — Quality & deployment
- Security review (`/security-review`), dependency audit, performance pass (10k seeded candidates), accessibility pass.
- Production config; deploy frontend + API + jobs worker with `EXECUTION_ENABLED=false`.
- Execution VM only when budget allows and the execution-security §7 checklist passes.
- **Exit:** the deployment runbook is verified.
