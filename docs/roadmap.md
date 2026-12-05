# Implementation Roadmap

Every phase follows the module workflow: understand → architecture → plan → **your approval** → implement → explain → verify → summarize. No phase starts without approval, and no git commit or push happens without your explicit instruction.

## Dependency graph

```mermaid
flowchart TD
  P1[1 Product & architecture docs ✅] --> P2[2 Foundation]
  P2 --> P3[3 Auth]
  P3 --> P4[4 Student profile & skills ✅]
  P3 --> P5[5 Organizations ✅]
  P4 --> P6[6 Challenges ✅]
  P6 --> P7[7 Submissions + queue ✅]
  P7 --> P8[8 Docker execution]
  P7 --> P9[9 Evidence engine]
  P8 --> P10
  P9 --> P10[10 Student dashboard]
  P5 --> P11[11 Discovery]
  P9 --> P11
  P11 --> P12[12 Compare, shortlist, notes]
  P6 --> P13[13 Admin UI]
  P8 --> P13
  P9 --> P14[14 AI skill guidance ✅]
  P12 --> P15[15 Quality & deployment]
  P13 --> P15
  P14 --> P15
```

Phases 8 and 9 can be done in either order: Phase 9 can be built and tested on stored evaluations, which tests can create. Phase 5 can run alongside Phases 4 and 6.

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

### Phase 6 — Challenge management ✅
- **Delivered:**
  - `challenges`, `challengeVersions`, `challengeTestCases`: frozen published versions, immutable test records shared between versions.
  - Admin API and pages: drafts, public and hidden test cases, publishing, new versions, discard, archive, delete, search and filters; audit entries.
  - Student explorer and challenge page (title search, difficulty and skill filters; sanitized Markdown), with a read limit.
  - The hidden-test leak test; a content loader, two demo challenges and three sample challenges (outside Git).
  - End-to-end challenge journeys; challenge pages downloaded on demand.
- **Changed from the original outline:** versions replace the test-set counter (P6-5); publishing doesn't require a validated reference solution yet (P6-1); the challenge admin pages were pulled forward from Phase 13 (P6-10); 3 sample challenges instead of 20 (P6-2).
- **Left for later:**
  - **Content:** the other 17 challenges of the coverage plan (evidence-rules §9), still to be written.
  - **Phase 7:** submissions pin a version; solved/attempted filter, attempts and reading rules for archived challenges.
  - **Phase 8:** validate every published version with GNU `g++` and calibrate limits (execution-security §3).
  - **Phase 13:** retroactive re-tag and regrade; a coverage warning when evidence exists.
- **Fixed in Phase 7:** the API now builds missing indexes in development (database-design §5).

### Phase 7 — Submissions & queue ✅
- **Delivered:** the submission model with frozen contents and conditional transitions; submit, history, detail, status, pinned version and retry; delivery with the submission as its own outbox; a recovery sweep; claim and lease coordination; student pages with a plain code editor; account deletion; the development index fix.
- **Changed from the earlier plan:** no `FakeExecutor` in the product (P7-1), a plain editor instead of Monaco (P7-2), no `EXECUTION_ENABLED` (P7-12), no `evaluations` collection yet, no verdicts or result panel.
- **Left for later:**
  - **Phase 8:** the evaluation handler; grade the backlog.
  - **Phase 9:** solved/attempted filters and the evidence trigger.
  - **Phase 13:** admin view of source code (audited), requeue, regrade, queue monitor.

### Phase 8 — Code execution and evaluation ✅ (local development only)
- **Delivered:** a dedicated sandbox VM with gVisor and its image and runner; one container per compile and test; grading with every verdict, stored results and `COMPLETED`; claim and fault accounting with a health gate; validation of published versions with GNU `g++` and an admin check action; result and validation pages; an attack corpus and tests against the real VM.
- **Changed from the earlier plan:** a dedicated Lima VM and gVisor instead of the local Docker with `runc` (P8-1, P8-2); a container per step (P8-3); limits and memory handling settled by testing (P8-4, P8-9, P8-10); grading waits for validation, publishing doesn't (P8-6); no evaluation record for platform failures (P8-8).
- **Left for later:**
  - **Before anyone else submits code:** the checklist in execution-security §8.
  - **Content:** time limits are checked, not calibrated, on a production-like host.
  - **Phase 9:** the evidence trigger after an evaluation.
  - **Phase 13:** regrade, requeue, queue and evaluation monitor.

### Phase 9 — Skill evidence, verification and evidence-based profiles ✅
- **Delivered:** `shared/evidence` (pure engine, rules v1); the mark inside settlement and the worker's recalculation loop; `skillEvidence` and `evidenceStates`; rebuild command and admin status page; real statuses on the profile, a per-skill evidence page and the public link; minimal employer discovery and candidate evidence; account deletion extended.
- **Changed from the earlier plan:** no queue or sequence fields on `studentProfiles`; statuses derived at read time; no events or search index (P9, A1–A3); discovery and the evidence pages pulled forward from Phases 10–11 (P9-2).
- **Left for later:** the remaining challenge content (evidence-rules §9); status history and a dashboard (Phase 10); filters, sorting and a search index if needed (Phase 11); regrade and retroactive re-tag (Phase 13); a solved/attempted filter on challenges.

### Phase 10 — Student dashboard ✅
- **Delivered:** the dashboard at `/student` (overview, next steps, skills grouped by status, recent submissions, profile completion and visibility); `totals` on `GET /api/evidence/me`; links from completion items to the profile sections. No new endpoint, collection or index.
- **Deferred:** status history (needs new stored data); a solved/attempted filter, and with it suggestions of a particular challenge.
- **Exit:** journeys 1 (E2E) and 2 (API integration test, not E2E) of testing-strategy §4. Journey 3 includes saving, notes and comparison, which belong to Phase 12.

### Phase 11 — Employer discovery ✅
- **Delivered:** the search page at `/employer/candidates` (assessable skills grouped by category, minimum status, removable chosen skills, reset, result cards, loading, empty, rejected and failed states) and the candidate page (skills grouped by status, claims apart, what Demonstrated requires, passed challenges, a way back to the same search). One API addition: `requirements` on the employer skill view. No new endpoint, collection, index or dependency.
- **Deferred (P11-1):** name search, profile filters (`studentProfiles.educationKeys`), recency, sort options, and a search index (only if measurements call for one).
- Nothing is cached for search; anything cached later must be removed in the request that turns discoverability off.
- **Exit:** `explain()` confirms index use (`candidates.test.js`); privacy tests (no email or source code; hiding takes effect immediately).

### Phase 12 — Compare, shortlist, notes ✅
- **Delivered:** the organization shortlist (save from search and the candidate page), private notes, and comparison of 2–4 shortlisted candidates. Collections `savedCandidates` and `candidateNotes`; `saved` on candidate results. No new dependency; no change to evidence rules or discoverability.
- **Decisions:** P12-1 to P12-3 (open-decisions.md).
- **Deferred:** ranking or scores, recommendations, notifications, messaging, pipeline stages, tags or folders, note history, exports, shortlist search and sorting.
- **Before real users:** a retention and access-request policy for notes.
- **Exit:** `e2e/tests/shortlist.spec.js`. (A pending organization being locked out is proven by API and frontend tests, not end to end.)

### Phase 13 — Admin management and operations ✅
- **Delivered:** admin navigation and dashboard; user search, suspension and reactivation; organization name search and member list; read-only skill view; full evidence recalculation in the worker with progress; worker heartbeat and an operations page; read-only audit log.
- **Decisions:** P13-1 to P13-4 (open-decisions.md).
- **Deferred:** skill editing; retroactive re-tag, regrade, requeue and an audited source-code view; never-verified account cleanup; failed-email history; bulk actions; admin role management; charts and alerting.
- **Exit:** admin authorization tests (`authzMatrix.test.js`); audit entries for every new action; `e2e/tests/admin.spec.js`.

### Phase 14 — AI-powered skill intelligence ✅
- **Delivered:** a skill gap view and rule-based challenge suggestions that work without AI, plus an optional AI explanation (opt-in, off unless configured).
- **Decisions:** A1 to A10 (open-decisions.md). New dependency: `@anthropic-ai/sdk` (backend).
- **Not done:** no real provider call has been made, so answer quality and token use are unmeasured.
- **Deferred:** chat, AI grading or challenge generation, employer-facing AI, ranking, prerequisite relationships between skills.
- **Exit:** `modules/insights/*.test.js`; `e2e/tests/insights.spec.js`.

### Phase 15 — Quality & deployment
- Security review (`/security-review`), dependency audit, performance pass (10k seeded candidates), accessibility pass.
- Production config; deploy frontend + API + jobs worker. Decide whether submissions are accepted before execution is public.
- A production execution host only when budget allows and the execution-security §8 checklist passes.
- **Exit:** the deployment runbook is verified.
