# Architecture — ProofWork

## 1. Shape of the system

ProofWork is a **modular monolith API** plus a **separate background worker**. The worker has two roles, and the two roles can be deployed on different machines.

```mermaid
flowchart LR
  B[Browser<br/>React + Vite] -->|HTTPS, cookies| API[API server<br/>Express modular monolith]
  API -->|Mongoose| M[(MongoDB<br/>source of truth)]
  API -->|BullMQ enqueue| R[(Redis<br/>queues only)]
  R --> EW[Execution worker<br/>evaluation queue]
  R --> JW[Jobs worker<br/>evidence / email / maintenance]
  EW -->|Docker Engine API| SB[[One gVisor container per step<br/>in a dedicated VM<br/>g++ + runner, no network]]
  EW --> M
  JW --> M
  JW -->|console or Resend| E[Email]
```

| Component | Responsibility | Trusts / holds |
|---|---|---|
| Frontend | UI, routing, forms, API calls, polling | Nothing; all authorization is on the server |
| API | Auth, authorization, business logic, validation, enqueueing jobs, discovery queries | JWT secret, DB credentials, Redis credentials |
| Execution worker | Claim evaluation jobs, run them in the sandbox, judge, persist evaluations; validate published versions | The sandbox VM’s Docker socket, DB, Redis (a scoped DB user in production) |
| Jobs worker | Evidence recalculation, email delivery, recovery sweeps | DB, Redis, email API key |
| Sandbox | One compile, or one run on one input | **Nothing**: no network, no secrets, no mounts |
| MongoDB | All persistent records | — |
| Redis | BullMQ queues, rate-limit counters | Temporary state only; losing it loses no records |

**Why split the worker into two roles:** the execution worker is the most exposed process, because it controls the Docker daemon that runs untrusted code. It should hold as few secrets as possible. Evidence, email and maintenance jobs need neither Docker nor isolation. In development both roles run in one process. In production the execution role runs alone on an isolated Linux VM (see [deployment.md](deployment.md)).

## 2. Repository layout

The project uses npm workspaces. There is one `package-lock.json`; each app keeps its own dependencies.

```text
proofwork/
├── package.json                 # workspaces: frontend, backend, worker, packages/*
├── docker-compose.yml           # local MongoDB (single-node replica set) + Redis
├── .nvmrc                       # 26
├── CLAUDE.md
├── README.md
├── docs/
├── e2e/                         # Playwright E2E against the real stack (Phase 3)
├── content/                     # git-ignored: real challenge files (hidden tests, solutions)
├── packages/
│   └── shared/                  # used by backend + worker
│       └── src/
│           ├── models/          # Mongoose schemas (one definition, two consumers)
│           ├── constants/       # enums and limits: roles, statuses, skill kinds
│           ├── text/            # normalizeKey, slugify, escapeRegExp
│           ├── queues/          # queue names, job payload schemas (zod)
│           ├── submissions/     # processing transitions, settling, source rules
│           ├── validation/      # recording a version check
│           ├── crypto/          # random tokens, hashing, HMAC, AES-GCM
│           └── evidence/        # rules (rules/v1.js), pure engine, recalculation
├── backend/                     # own package.json + .env.example (C1: one env template per app)
│   └── src/
│       ├── config/              # env validation (zod), db, redis, logger
│       ├── middleware/          # auth, csrf, rateLimit, validate, error, requestId
│       ├── modules/
│       │   ├── health/          # ✅
│       │   ├── auth/            # ✅ routes, controller, service, validators, tests
│       │   ├── users/           # ✅ account deletion
│       │   ├── students/        # ✅ own profile, visibility, public link, claims, public profile
│       │   ├── skills/          # ✅ search, categories, taxonomy seeding
│       │   ├── organizations/   # ✅ organizations, review (/api/admin/organizations), members, invites
│       │   ├── challenges/      # ✅ explorer, authoring, versions, content loader
│       │   ├── submissions/     # ✅ submit, history, detail, pinned version, retry
│       │   ├── evidence/        # ✅ own evidence, admin status, recalculation requests
│       │   ├── candidates/      # ✅ discovery, shortlist, private notes; other filters and sorting deferred
│       │   └── admin/           # Phase 13: accounts, counts, skills, audit and operations views (owns no collection)
│       ├── lib/                 # errors, responses, cookies, tokens, transactions, guards, cursor, policies
│       ├── scripts/             # createAdmin, ensureIndexes, seedSkills, seedChallenges, reconcileClaimCounts, seed/
│       ├── app.js               # builds the Express app (no listen; testable)
│       └── server.js            # listen + graceful shutdown
├── worker/
│   ├── sandbox/                 # ✅ vm.yaml, Dockerfile, runner.c (trusted, PID 1)
│   ├── test/                    # ✅ attacks/*.cpp and exec/ tests against the real VM
│   └── src/
│       ├── config/
│       ├── processors/
│       │   ├── evaluation.js    # ✅ execution role: admission, claims, leases, faults
│       │   └── email.js         # ✅ jobs role
│       ├── submissions/         # ✅ jobs role: the recovery sweep and its timer
│       ├── evidence/            # ✅ jobs role: recalculates students marked as due
│       ├── sandbox/             # ✅ the only code that talks to Docker
│       ├── execution/           # ✅ compile and run, classification, compiler messages
│       ├── evaluation/          # ✅ judging, comparison, health gate, wiring
│       ├── validation/          # ✅ checking published versions
│       └── index.js             # starts roles from WORKER_ROLES=execution,jobs
└── frontend/
    └── src/ …                   # see §4
```

**Why `packages/shared`:** the API and the worker read and write the same collections. A single schema definition prevents drift. The evidence engine lives here as pure functions, so it can be unit-tested without a database or a queue.

**JavaScript, not TypeScript** (your choice). Runtime validation is done with zod at every boundary: HTTP input, environment variables and job payloads. JSDoc types go on shared models and the evidence engine.

**Node.js 26 LTS** across all apps (`.nvmrc`, `engines` in every `package.json`).

`packages/shared` was created in Phase 3, when the first models needed sharing. It currently exports `./models`, `./constants`, `./text`, `./queues` (queue names, job schemas and delivery), `./submissions` (state transitions and source rules), `./validation` (recording a version check) and `./crypto` (token, HMAC and AES-GCM helpers). It also exports `./evidence`.

`e2e/` (root) holds the Playwright end-to-end suite. It runs the whole stack on separate ports, a separate database (`proofwork_e2e`) and Redis database 1 (testing-strategy §5).

## 3. Local vs production infrastructure

| Concern | Local development (₹0, the initial target) | Production (later, before public launch) |
|---|---|---|
| MongoDB | Docker Compose, `mongo:7` as a **single-node replica set** (so transactions work) | MongoDB Atlas (M0 free for demo; paid tier for real traffic) |
| Redis | Docker Compose `redis:7`, `maxmemory-policy noeviction`, password set | Managed Redis with TLS + auth, `noeviction` |
| API | `node --watch` on `localhost:4000` | Container on a Node host behind HTTPS |
| Frontend | Vite dev server `localhost:5173`; `/api` proxied to `:4000` | Static hosting on `app.<domain>` |
| Cookies | Same origin through the Vite proxy; `COOKIE_SECURE=false` | `api.<domain>` + `app.<domain>`, `Secure`, `SameSite=Lax` |
| Email | `EMAIL_TRANSPORT=console`: the full email is printed to the jobs-worker log | `EMAIL_TRANSPORT=resend` |
| Execution worker | Node process on the host; code runs in gVisor containers in a dedicated Lima VM (execution-security §2) | Dedicated Linux host with gVisor, nothing else on it |
| Code execution | The local sandbox VM, for the developer only | Only after the checklist in execution-security §8 |
| Secrets | `.env` (git-ignored) | Platform secret stores |

**Code execution is off unless configured.** Without `SANDBOX_DOCKER_SOCKET` and `SANDBOX_IMAGE` the worker builds no evaluator and submissions stay queued; with `NODE_ENV=production` it refuses those settings (P8-1). There is no separate switch (P7-12). Whether a public deployment should accept submissions at all is decided at Phase 15.

**gVisor on macOS.** It runs inside the Linux sandbox VM (arm64), so local development uses the same runtime a production host would. The earlier plan to develop with `runc` was dropped (P8-2).

## 4. Frontend architecture

**Stack:** React 19, Vite, JavaScript, Tailwind CSS v4, React Router 7 (data router: `createBrowserRouter`), Axios, Lucide React, a plain code editor (Monaco may replace it later, P7-2), Recharts (only where a chart answers a real question, such as the difficulty breakdown).

```text
frontend/src/
├── app/            # main entry, the route table, pages loaded on demand
├── layouts/        # AppLayout (header per role, notices, verify-email banner)
├── components/     # shared primitives: Button, TextField, PasswordField, TextArea, Select,
│                   # Switch, Section, EditableSection, Detail, ExternalLink, Alert, Spinner,
│                   # ErrorState, Avatar, EvidenceStatusBadge, OrgStatusBadge,
│                   # Markdown, CodeBlock, DifficultyBadge, ChallengeStatusBadge,
│                   # SubmissionStateBadge, VerdictBadge
├── features/
│   ├── auth/          # pages, AuthProvider, guards, auth API
│   ├── account/       # security settings (password, deletion)
│   ├── home/          # landing page
│   ├── students/      # student home and profile pages, sections, API, validation
│   ├── skills/        # skill search (combobox), claimed-skill list, topic picker, skills API
│   ├── publicProfile/ # /p: token handling and the read-only profile
│   ├── organizations/ # employer pages: create, status, details, members, invitations
│   ├── invites/       # /invite: token handling, preview and accept
│   ├── challenges/    # /challenges: explorer and challenge page
│   ├── admin/         # admin home, organization review, challenges/ (authoring)
│   ├── system/        # not-found and error pages
│   ├── submissions/   # submit panel and code editor, history, detail, pinned version
│   └── …              # evidence, candidates
├── services/       # http.js (the one axios client), sessionRefresh.js, errors.js
├── hooks/          # useSubmit, useResource, useDebouncedValue, useUnsavedChanges
├── utils/          # formatDate
├── styles/         # index.css (Tailwind v4 theme)
└── test/           # fake backends, render helper
```

**Routes today**

| Path | Access |
|---|---|
| `/`, `/check-email`, `/verify-email`, `/forgot-password`, `/reset-password`, `/p`, `/invite` | anyone |
| `/login`, `/register` | signed out |
| `/settings/security`, `/challenges`, `/challenges/:slug` | signed in |
| `/student`, `/student/profile`, `/submissions`, `/submissions/:id`, `/submissions/:id/challenge` | students |
| `/employer`, `/employer/organization`, `/employer/organization/members` | employers |
| `/admin`, `/admin/organizations`, `/admin/organizations/:id` | admins |
| `/admin/challenges`, `…/new`, `…/:id`, `…/:id/edit`, `…/:id/tests/new`, `…/:id/tests/:testId`, `…/:id/versions/:number` | admins |

Each feature folder keeps its API calls in an `api.js` and its pages and components together. Shared code moves to `components/` or `hooks/` only when a second feature needs it.

**Key mechanisms**
- **Auth state.** `AuthProvider` is the single owner of sign-in state.
  - It calls `GET /api/auth/me` on load and exposes `{status, user, notice}` plus the actions: `login`, `logout`, `changePassword`, `deleteAccount`, `refreshUser`.
  - It tells other tabs about sign-in changes over a `BroadcastChannel`.
  - Route guards (`RequireAuth`, `RequireRole`, `GuestOnly`) are **for user experience only**. The server enforces everything.
- **HTTP client** (`services/http.js`), the only place that knows about CSRF and refresh:
  - Axios is created with `withCredentials: true`.
  - A request interceptor copies the `pw_csrf` cookie into the `X-CSRF-Token` header on unsafe methods, fetching `/auth/csrf` first if there's no token.
  - A response interceptor:
    - `CSRF_INVALID` → new token, retry once.
    - `TOKEN_EXPIRED` → one shared refresh (`services/sessionRefresh.js`: single flight within the tab, Web Locks across tabs), then replay the request once.
    - A failed refresh or `UNAUTHENTICATED` → a `sessionEvents` 'expired' event, and the user is signed out.

  Details in auth-design §10.
- **Loading data** (`hooks/useResource.js`): ignores responses that arrive after a newer request, a local update or unmount, and re-fetches if data was replaced mid-request, so a slow response can't overwrite newer state.
- **Student writes.** Profile and visibility changes are sent one at a time (`features/students/api.js`), because each returns the whole profile. Student pages are keyed by user id, so switching accounts never shows another person's state.
- **Unsaved work** (`hooks/useUnsavedChanges.js`): one guard per page asks before in-app navigation, tab close or sign-out. An ended session redirects without asking.
- **Public profile** (`features/publicProfile/`): the token is read from `/p#<token>`, kept only in memory, removed from the address bar, and sent only as `X-Profile-Token`. The page adds `noindex`.
- **Organizations** (`features/organizations/`): one layout loads `{organization, role}` for all employer pages and re-reads it on navigation and after refusals. `roles.js` decides which controls to offer; the server decides what is allowed.
- **Invitations** (`features/invites/`): the token is read from `/invite#token=…`, held only in memory (so it survives signing in), removed from the address bar, and sent only in request bodies.
- **Mirrored rules.** The client repeats the link rules and limits for quick feedback; `rules.parity.test.js` (in `students/`, `organizations/`, `admin/challenges/` and `submissions/`) imports the server code and fails if they drift. The server is the authority.
- **URL as state.** Challenge filters (and, later, discovery filters) live in query parameters, so results can be shared and the back button works. Lists are sent as repeated parameters (`skill=a&skill=b`).
- **Challenge text** is turned into markup in one place, `components/Markdown.jsx` (`react-markdown`): raw HTML shows as text, images are left out, and only http(s) links work. It is plain CommonMark, so tables show as text.
- **Private notes** (`features/shortlist/components/NotesPanel.jsx`): not loaded through `useResource`, because a refusal must discard what is held. A 401, 403 or 404 drops saved notes and keeps typed text read only; an answer to a request made before the refusal is ignored; one write runs at a time. A session that ends redirects to sign-in and discards typed text on purpose: drafts are never put in browser storage or sent on their own.
- **Forms with validation** use `components/Form.jsx` (`hooks/useErrorFocus.js`): after a failed attempt, focus goes to the first `aria-invalid` field, or back to the pressed control when the failure is shown as an alert. Typing, a key press or a click cancels this, so a late error doesn't take focus. Field messages are not live regions, to avoid announcing them twice.
- **Document titles.** Each route carries fixed text in `handle.title`; `AppLayout` sets `<title> | ProofWork` (`hooks/useDocumentTitle.js`). Never put names or content in a title.
- **Focus and touch.** When a submit replaces or disables the pressed control, focus moves to what says the outcome (`SubmitPanel`, `AuthCard`, `NotesPanel`). On coarse pointers, controls are at least 44 px, except links inside a sentence.
- **Challenge editing** sends the revision on screen. After `STALE_REVISION` the editor keeps this person's edits on top of the latest draft, names fields both changed, and saves only when asked again.
- **Pages on demand.** Challenge and submission pages (`app/challengePages.jsx`, `app/submissionPages.jsx`) load when first opened, with the Markdown library; a failed download shows the error page, which can reload.
- **Polling** (`features/submissions/useSubmissionPolling.js`): waits 1 s, then 1.5×, capped at 5 s. It stops at a final state (loading the result once it is `COMPLETED`), after 2 minutes of waiting, when the session ends or the page closes; pauses while the tab is hidden; doubles the wait on errors (≤ 30 s) and waits 30 s on a `429`.
- **Unsubmitted code** (`features/submissions/draftStore.js`): memory only, keyed by user and challenge. It survives moving around and signing in again after an expired session; sign-out (in any tab), account deletion or another account discards it; closing the tab asks first (P7-15).
- **Data fetching.** Plain Axios plus small hooks for the MVP. React Query is not added unless caching or invalidation pain shows up.
- **Design tokens.** Tailwind v4 is configured in CSS: a light palette (Phase 15, stage 5, replacing the earlier dark one) is defined in an `@theme` block in `src/styles/index.css` (there is no `tailwind.config.js`), using semantic names (`canvas`, `surface`, `elevated`, `line`, `control`, `fg`, `muted`, `on-accent`, `accent`, `accent-2`, `success`, `warning`, `danger`). Each one becomes utilities such as `bg-surface`, `text-fg`, `border-line`. Components use the semantic names, never hex values. The font is Inter. Contrast is checked by `styles/tokens.test.js`. Shared button, field and panel classes are in `components/styles.js`. The shell is a sidebar from the `lg` breakpoint (1024 px) and a menu button below it, with each role's links in `layouts/navigation.js`; there is a skip link, Escape closes the menu, and reduced-motion preferences are respected.
- **Status semantics.** `EvidenceStatusBadge` is the single place that maps a status to its color, icon and label. The labels are always: Claimed, Assessed, Partially demonstrated, Demonstrated.

## 5. Backend architecture

**Stack:** Express 5, Mongoose 9, zod, argon2, jsonwebtoken, cookie-parser, helmet, cors, express-rate-limit with a Redis store, BullMQ, pino.

**Module anatomy** (each folder under `modules/`):

```text
x.routes.js       # path → middleware chain → controller; no logic
x.controller.js   # read validated input, call service, shape response
x.service.js      # business rules, authorization checks on resources, DB calls
x.validators.js   # zod schemas for body/query/params
x.serializers.js  # role-specific output shaping (e.g., student vs employer view)
x.test.js         # integration tests (supertest)
```

**Boundaries today.** `skills` owns the `skills` collection and exports its serializer. `students` owns `studentProfiles` and `studentSkills`, reads skills, and writes only `users.fullName` and `users.dataVersion`. It also serves the public router (`/api/public`). `organizations` owns `organizations`, `organizationMembers`, `organizationInvites` and its audit entries; it serves `/api/organizations`, `/api/invites` and `/api/admin/organizations`, reads users, writes only `users.dataVersion` (guards), and exports its account-deletion step. `challenges` owns `challenges`, `challengeVersions`, `challengeTestCases` and its audit entries; it serves `/api/challenges` and `/api/admin/challenges`, reads skills, writes only `skills.claimVersion` (the skill guard), and includes the content loader (`npm run seed:challenges`). It stores no user ids, so it has no account-deletion step. `submissions` owns `submissions`, reads `evaluations` (written by the worker) and deletes them with the account, serves `/api/submissions`, writes only `users.dataVersion` (the account guard), reads challenges through the challenges module (`submissionAccess.js`) and exports its account-deletion step. The worker changes a submission's processing fields and result through `@proofwork/shared/submissions`, adds `evaluations` and `challengeValidations`, and sets a version's `validatedAt` through `@proofwork/shared/validation`. `users` owns account deletion, which runs each module's deletion step in one transaction.

**Skill guidance (Phase 14).** `insights` owns `skillInsights` and `aiUsage`, serves `/api/insights`, reads evidence, claims, skills and open challenges (`challenges/insightAccess.js`), writes nothing else (apart from the account guard) and exports no result to any other module. Rules choose the candidates; a model only picks among them and words an explanation. `insights/provider/anthropic.js` is the only code that calls an outside AI service: one request with no tools, made synchronously in the API (30 s timeout, one retry), off unless configured. There is one injected `generate()` function, not a multi-provider layer. It never touches student code.

**Request pipeline**

```text
requestId → pino-http → helmet → cors (allow-list) → json(limit 100kb)¹ → cookieParser
→ csrf (unsafe methods) → rateLimit (route-specific) → authenticate → requireRole
→ validate(zod) → controller → service → serializer → respond
                                         ↘ errors → errorHandler (single format)
¹ not for /api/admin/challenges (up to 5 MB after requireRole(ADMIN)) or POST /api/submissions
  (up to 400 KB after authentication, role, verification and rate limits)
```

- **Errors.** Services throw `AppError(code, httpStatus, message, details)`. The error handler maps zod errors, Mongoose duplicate-key errors (`11000` → `409 CONFLICT`) and unknown errors (→ `500 INTERNAL`, logged with requestId, without exposing internals).
- **Response format.** See [api-contracts.md](api-contracts.md#1-conventions).
- **Authorization.**
  - Route-level `requireRole`, plus policy functions in `lib/policies.js` called from services.
  - Examples: `assertOrgMember(user, orgId, {roles, requireActive})`, `assertCandidateVisible(studentId)`.
- **Serializers.** These are the defense against data leaks. Each serializer lists explicitly which fields go out (an allow-list). Example: `toEmployerCandidateView(profile, evidence)` cannot emit `email` or `sourceCode`, because those fields are never selected.
- **Config.** `config/env.js` parses `process.env` with zod at startup and refuses to start if a variable is missing or malformed.
- **Shutdown.** On SIGTERM: stop accepting requests, close BullMQ queue connections, then close Mongoose.

## 6. Worker architecture

```text
worker/src/index.js
  reads WORKER_ROLES ("execution", "jobs", or both)
  jobs      → Worker('email', emailProcessor, {concurrency: 2})                 ✅
              (not started with EMAIL_TRANSPORT=none: its jobs wait)
              recovery sweep on a timer (SWEEP_INTERVAL_MS)                     ✅
              evidence loop (a timer over MongoDB; no queue), rebuild batches    ✅
  any       → heartbeat in Redis every 15 s, expiring after 45 s                ✅
  execution → only with a sandbox configured:
              Worker('evaluation') and Worker('validation'), paused while the sandbox
              can't be used; validation sweep and container cleanup on timers      ✅
```

Email availability doesn't decide whether the worker runs: submission recovery and evidence updates need MongoDB and Redis only (recovery both, evidence MongoDB).

| Queue | Job | Producer | Payload | Job ID (deduplication) |
|---|---|---|---|---|
| `evaluation` | `evaluate` | API (submit, retry), recovery sweep | `{submissionId}` | `submission-<submissionId>`; `attempts: 1`, finished jobs removed |
| `validation` | `validate` | API (admin request), the worker's validation sweep | `{challengeVersionId}` | `version-<id>`; `attempts: 1`, finished jobs removed |
| `email` | `send` | API | `{template, userId, sealedToken?, orgId?}` or `{template: ORG_INVITE, inviteId, sealedToken}` (auth-design §6.2): no address, token AES-GCM encrypted | BullMQ id; `removeOnComplete`/`removeOnFail` |

**Job payloads carry only IDs.** The worker re-reads everything from MongoDB, so Redis never holds source code, test data or personal information.

**MongoDB is the source of truth** for what needs processing and how often it has been tried; BullMQ only wakes a worker (submission-lifecycle §3–§5).

**One exception: email links.** A link needs the raw single-use token, and the database stores only its hash. Email jobs therefore carry the token **encrypted** (AES-256-GCM with `JOB_PAYLOAD_KEY`, which only the API and the jobs worker hold). Redis sees ciphertext only, and jobs are removed once finished (decision E). The shared zod schema rejects any other field, including a plaintext email address or token.

**Execution layers.** `sandbox/` states what happened in one container (report, output, exit); `execution/` turns that into a classified result and throws on platform failures; `evaluation/` and `validation/` load data, compare outputs and record results. Expected outputs are compared **outside** the sandbox, which never sees them. No stand-in executor ships in the product. Details: [execution-security.md](execution-security.md).

**Heartbeat (Phase 13).** `ops:heartbeat:<random id>` holds the worker's roles, start time, sandbox state from its existing health check, and when the recovery and evidence loops last finished. It is read only by `GET /api/admin/operations`. It is a sign of life, not monitoring: nothing alerts, nothing is kept as history, and it names no machine or process.

## 7. Data flow summary

```text
Submit:   Browser → API (validate, rate limit) → transaction: user guard → current version →
          insert Submission QUEUED → queue job {submissionId} (≤ 2 s) → 202
Recover:  Jobs worker, every 15 s: release expired leases → deliver due submissions
Validate: Exec worker compiles a published version's reference solution → runs its tests →
          records the result; if all pass, sets validatedAt and makes submissions due
Execute:  Exec worker: sandbox ready and version validated → claims (QUEUED→PROCESSING,
          lease) → pinned version, tests, source → sandbox → compare → one transaction:
          insert Evaluation, settle the submission COMPLETED
          (the same transaction marks the student's evidence as due)
Evidence: Jobs worker loop → one transaction per due student → recalculate every skill from stored results →
          replace that student's skillEvidence rows. The API derives statuses when reading
Read:     Browser polls /api/submissions/:id/status while the state can change
Discover: Employer → API → indexed query on skillEvidence + live visibility check → serializer → page
Profile:  Browser → API (session, role STUDENT, validate) → transaction (user guard) → MongoDB
Claim:    … → transaction: guard → profile → counter < 30 → insert claim
Share:    /p#token → browser keeps token in memory → GET /api/public/profile (X-Profile-Token)
          → lookup by SHA-256 → allow-listed fields
Author:   Admin → transaction: challenge guard (revision) → draft version and test records
Publish:  … → checklist → freeze the version → point the challenge at it → skill guard
Solve:    GET /api/challenges/:slug → current published version → public tests only
```

## 8. Architecture decision records

| # | Decision | Alternatives | Why | Cost we accept |
|---|---|---|---|---|
| ADR-1 | Modular monolith + separate worker | Microservices | One deployable app for a solo developer; module boundaries are kept in code; the worker is separate only where isolation is required | Modules share one database, so discipline is needed to keep boundaries |
| ADR-2 | Worker split into execution and jobs roles | One undifferentiated worker | The execution host is high risk and should hold the fewest secrets | Two process configurations |
| ADR-3 | npm workspaces with `packages/shared` | Duplicate models; publish a package | One schema definition, no publishing | Workspace setup |
| ADR-4 | Evidence = full recalculation per student from the source data | Incrementing counters | Idempotent; handles regrades, retags, rule changes and duplicate jobs naturally | Recalculation reads all of a student's evaluations (small: bounded by number of challenges × attempts) |
| ADR-5 | Each submission pins a challenge version and snapshots its tags and difficulty | Always use current content | Evidence doesn't silently change when content is edited (E6), and a submission is judged against what it was sent for; retroactive re-tag is an explicit admin action | Slightly more logic in effective-skill resolution |
| ADR-6 | Discovery queries `skillEvidence` and checks visibility live (replaces the planned `candidateSearchIndex`) | A copied search read model | Nothing to keep in step; hiding takes effect at once; indexed and fast at current sizes | Profile filters, if added, may need an index or a read model |
| ADR-7 | Expected outputs never enter the sandbox | Compare inside the container | Program can't read answers | Output streamed back to worker (capped) |
| ADR-8 | Evidence rules in code, versioned | Admin-editable thresholds in the database | Reviewable, testable, reproducible (E10) | Threshold change requires a deploy + backfill |
| ADR-9 | Short JWT access token + rotating opaque refresh token | Long-lived JWT; server sessions only | Revocable sessions, theft detection, cheap request authentication | Refresh complexity on the client |
| ADR-10 | Load the user from the database on every authenticated request | Trust JWT claims | Suspension and role changes take effect immediately | One indexed lookup per request |
| ADR-11 | Status polling | SSE/WebSocket | Simple, works through any proxy (D8) | Small request overhead |
| ADR-12 | Offset-free cursor pagination | `skip`/`limit` | Stable, efficient at depth | Cursor encoding per sort |
| ADR-13 | ~~`EXECUTION_ENABLED` kill switch~~ Withdrawn in Phase 7 (P7-12): evaluation exists only when a sandbox is configured, and never in production (P8-1) | A flag that only refuses submissions | A setting shouldn't imply an executor exists | A public deployment that must refuse submissions needs another answer (Phase 15) |
| ADR-14 | Refresh tokens: `sessions` + `refreshTokens`, successor derived by HMAC (auth-design §2.4) | One token per session record; storing raw tokens to replay them | Duplicate refreshes get the same token (Q5) while only hashes are stored | A 10 s replay window, documented and accepted |
| ADR-15 | Account deletion as an ordered list of steps in one transaction, after a committed session revocation | Background cleanup jobs; soft delete | A hard delete with no partial states (R5); later modules plug in a step + test | Each module must remember to register its step, which the no-leftovers test enforces |
| ADR-16 | Public profile link: 256-bit token, only its hash stored, carried in the URL fragment and then the `X-Profile-Token` header | A stored slug; the token in the API path | A database leak yields no usable links; the token stays out of web-server and request-path logs; revocable | The link can be shown only once; the browser's own history may keep it |
| ADR-17 | `claimedSkillsCount` changed in the same transaction as the claim | Count then insert; unlimited claims | The 30-claim limit holds under concurrency | A denormalized counter, with a reconcile command |
| ADR-18 | `users.dataVersion` bumped inside every transaction that creates or overwrites a user's data, including authentication writes and invitations to their address | Checking the user exists outside the transaction | A write racing account deletion can't leave data behind (R5), and a session can't follow a password change | One extra write per such mutation; sign-ins of one account commit one at a time |
| ADR-19 | Each claim transaction writes to the skill it claims, only while the skill is `ACTIVE` | Checking the status before or inside the transaction without writing | A claim can't commit after the skill's retirement (P4-3) | Simultaneous claims of one skill are serialized |
| ADR-20 | Every transaction changing an organization, its members or invitations writes the organization document first (database-design §2.9a) | Counting owners without a shared write; a distributed lock | Two changes can't each count the other's owner (write skew); no new infrastructure | Changes within one organization commit one at a time |
| ADR-21 | Invitation tokens: hashed, in the URL fragment, then only in request bodies and browser memory (auth-design §6.3) | The token in an API path; storing it in the browser | Stays out of server logs, history and storage | A reload needs the email link again |
| ADR-22 | Published challenge versions are frozen; test cases are immutable records that versions refer to (database-design §2.10a–2.11) | Editing in place with a version counter; copying test data into each version | History stays exact, nothing is duplicated, and later edits can't change what a submission was judged against | A changed test is a new record; unused ones must be cleaned up |
| ADR-23 | Every admin write on a challenge sends its revision, bumped first inside the transaction | Last write wins; locks | No interleaved or silently overwritten changes between admins, with no new infrastructure | A stale page must reload before writing |
| ADR-24 | A larger body limit only on the admin challenge routes, applied after authorization | Raising the global limit; uploading files separately | Test cases up to 1 MB fit, while no one else can send large bodies | One path is excluded from the global parser |
| ADR-25 | The submission document is the queue's outbox, with a recovery sweep driven by MongoDB (submission-lifecycle §3–4) | An outbox collection; relying on BullMQ retries and repeatable jobs | Stored work survives any Redis loss, with one write and nothing extra to delete or retain | Waiting submissions are re-checked periodically |
| ADR-26 | MongoDB counts coordination claims; BullMQ doesn't retry | BullMQ `attempts` | Recreating a job can't reset a limit | The worker implements release and backoff itself |
| ADR-27 | Submitting reads the challenge without writing it; acceptance is decided by the transaction's snapshot (P7-7, submission-lifecycle §2) | A write guard on the challenge document | Submissions to one challenge never queue behind each other; the result is still serializable | A submission overlapping an archive is accepted and may commit after it |
| ADR-28 | A retry is a new submission that points at the failed one (P7-11) | Resetting the failed record | History stays exact and claim counts are never reset | Two records for one piece of work |
| ADR-29 | A dedicated VM with no host folders, and gVisor, for code execution (P8-1, P8-2) | The default Colima VM; `runc` | An escape from a container reaches neither the Mac's files nor a shared kernel | A second VM to set up; slower system calls |
| ADR-30 | A fresh container for the compile and for each test (P8-3) | One container per submission | Nothing carries over between tests; a memory kill belongs to one step | About 60–100 ms per test of container overhead |
| ADR-31 | Claims and faults counted separately; an unusable sandbox pauses the consumer (P8-5) | One claim limit | Outages never fail a student's submission | Two counters, and a health check |
| ADR-32 | Grading waits for validation; publishing doesn't require it (P8-6) | Require validation to publish | Authoring and the content loader are unchanged | A broken version leaves submissions queued until a new one is published |
| ADR-33 | A durable mark in MongoDB drives recalculation | A BullMQ queue; calculating inside grading | The mark commits with the result; evidence bugs can't block grading; Redis outages don't matter | Evidence appears a few seconds after the verdict |
