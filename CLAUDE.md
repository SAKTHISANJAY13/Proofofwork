# CLAUDE.md — working rules for ProofWork

Read [docs/README.md](docs/README.md) first. The docs are the approved source of truth and describe what is built; sections for later phases are marked as such. [docs/open-decisions.md](docs/open-decisions.md) records every approved decision (E/P/S/D/R/Q/P4–P8 IDs). Don't re-ask decided questions, and don't change approved decisions silently.

## Status

| Phase                                                                          | State                            |
| ------------------------------------------------------------------------------ | -------------------------------- |
| 1 Architecture · 2 Foundation · 3 Authentication · 4 Student profiles & skills | ✅ done                          |
| 5 Organizations                                                                | ✅ done                          |
| 6 Challenge management                                                         | ✅ done                          |
| 7 Submissions and queue                                                        | ✅ done                          |
| 8 Code execution and evaluation                                                | ✅ done (local development only) |
| 9 Evidence, skill verification, minimal discovery                              | ✅ done                          |
| 10 Student dashboard                                                           | ✅ done                          |
| 11 Employer discovery                                                          | ✅ done                          |
| 12 Shortlist, notes and comparison                                             | ✅ done                          |
| 13 Admin management and operations                                             | ✅ done                          |
| 14 AI-powered skill guidance                                                   | ✅ done                          |
| 15                                                                             | not started (docs/roadmap.md)    |

## How we work

- Work one roadmap phase at a time: understand → architecture → plan → **wait for approval** → implement only the approved scope → explain → verify → summarize. Never start the next phase on your own.
- The developer is learning. Explain _why_, not just _what_.
- **Never `git commit` or `git push` without explicit instruction.**
- Change approved docs only when explicitly approved. Then edit narrowly.
- Report verification honestly. Never claim a check passed that wasn't run.

## Architecture

A **modular monolith** API (`backend/`) plus a separate **worker** (`worker/`), a React app (`frontend/`) and `packages/shared` used by API and worker. MongoDB is the source of truth; Redis holds queues and rate-limit counters. No microservices.

**Module boundaries** (`backend/src/modules/`):

| Module          | Owns                                                    | Notes                                                                                                                                |
| --------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `auth`          | users (credentials), sessions, refresh and email tokens |                                                                                                                                      |
| `users`         | account deletion                                        | runs every module's deletion step                                                                                                    |
| `students`      | studentProfiles, studentSkills                          | writes only `users.fullName` / `users.dataVersion`; also serves `/api/public`                                                        |
| `skills`        | skills                                                  | search, categories, seeding; exports `toSkillView`                                                                                   |
| `organizations` | organizations, members, invites, their audit entries    | also serves `/api/invites` and `/api/admin/organizations`                                                                            |
| `challenges`    | challenges, versions, test cases, their audit entries   | serves `/api/challenges`, `/api/admin/challenges`; reads skills; content loader                                                      |
| `submissions`   | submissions                                             | serves `/api/submissions`; reads challenges via `submissionAccess.js`; reads (and deletes with the account) the worker's evaluations |
| `evidence`      | skillEvidence, evidenceStates (with `shared/evidence`)  | serves `/api/evidence`, `/api/admin/evidence`                                                                                        |
| `candidates`    | savedCandidates, candidateNotes                         | serves `/api/candidates` and the shortlist under `/api/organizations/:orgId`; reads through evidence and students exports            |
| `admin`         | — (read views; accounts change only through `auth`)     | serves `/api/admin/{stats,users,skills,audit-logs,operations}`                                                                       |
| `insights`      | skillInsights, aiUsage                                  | serves `/api/insights`; reads evidence, claims, open challenges                                                                      |
| `health`        | —                                                       |                                                                                                                                      |

A module changes only its own collections. Shared schemas, enums, queue contracts, crypto and text helpers live in `@proofwork/shared` (`/models`, `/constants`, `/queues`, `/submissions`, `/evidence`, `/validation`, `/crypto`, `/text`). The worker adds `evaluations`, `challengeValidations` and `emailStats` (counts only: never put a recipient, user or token in it).

## Hard rules (from the spec and docs)

1. Student code never runs in the API process. Execution belongs only to the worker's sandbox.
2. Hidden test inputs and expected outputs never reach anyone but an administrator.
3. Submissions never change. Evaluations are only ever added.
4. Evidence is a deterministic, versioned recalculation from stored evaluations. No running counters, no ML.
5. `INTERNAL_ERROR` (infrastructure failure) never counts against a student.
6. Authorize every protected operation on the backend: role + resource. Frontend guards are only for user experience.
7. Validate every input with zod. Use the standard response envelopes.
8. No secrets in git. Every frontend `VITE_*` variable is public.
9. No paid service may be a prerequisite for local development, and security is never weakened to fit the budget.
10. Avoid unnecessary dependencies and abstractions.

## API and validation conventions

- `{data, meta?}` on success; `{error: {code, message, details?, requestId}}` on failure. Contracts: docs/api-contracts.md. Don't change a contract silently.
- Layout: `*.routes.js` → `*.controller.js` → `*.service.js`, plus `*.validators.js`, `*.serializers.js`, `*.test.js`. No business logic in routes.
- `validate({body, query, params})` with `.strict()` zod schemas; read `req.valid`. Map writable fields explicitly; never spread a request body into a database update.
- Expected errors: `throw new AppError(code, status, message, details)`. Unknown errors become a generic 500.
- Responses are built by serializers from an allow-list of fields.

## Authentication and authorization (docs/auth-design.md)

- Never store or log raw tokens or passwords; tokens are stored as hashes. Email job payloads carry ids (`userId`, `orgId` or `inviteId`) + an AES-GCM `sealedToken`, never an address or plaintext token.
- Guards: `authenticate` → `requireRole(...)` → `requireVerified` (→ `requireActiveOrg`, for candidate data). Unsafe methods need CSRF (applied globally).
- Identity comes only from the session (`req.user.id`). Own-data routes are `/…/me/…` and take no user id.
- A `:orgId` is never trusted: `requireOrgMember` answers 404 to non-members, and services re-check inside the transaction (`lib/policies.js`). Admins review organizations but never manage members.
- Every new route goes into the authorization matrix (`backend/src/test/authzMatrix.test.js`); organization routes also into `organizationMatrix.test.js`.
- Invitation tokens travel only in request bodies; the frontend keeps them in memory only (`features/invites/`).

- Email goes through the transport contract in `worker/src/email/transport.js`. No fallback transport; production refuses the console. A link is sent only while its token works. Errors that reach BullMQ carry fixed text and codes, never a provider's message.

## Public profile security (docs/api-contracts.md §5)

- `GET /api/public/profile`, token **only** in the `X-Profile-Token` header; never in a path, query string, log or storage.
- Token: 256-bit random, only its SHA-256 stored, shown once, replaceable and revocable.
- The response is exactly `toPublicProfileView`'s fields: no email, ids, settings or timestamps. Every failure is the same 404. Keep `no-store`, `noindex`, the 60/min/IP limit (allows if Redis is down) and log redaction (`app.js`, `config/logger.js`).
- Frontend (`features/publicProfile/`): read `/p#<token>`, keep it in memory, clear the address bar. **Add no analytics or third-party scripts.**

## Skills, claims and evidence status

- A claim is self-declared. No claim or evidence row stores a status and no endpoint accepts one: the server derives it (`deriveStatus`). Never label a claim as demonstrated.
- Skills are never deleted: retire with `status: INACTIVE`. Existing claims and evidence stay readable; inactive skills can't be newly claimed.
- The taxonomy is `backend/src/scripts/seed/skills.data.js` (`npm run seed:skills`). Never change a slug. Keep Trees & Graphs as one topic (R1).
- Profile completion measures completeness only; it never feeds evidence or ranking.

## Challenges (docs/database-design.md §2.10–2.11)

- Published versions are frozen and test records are never updated: change a draft, which inserts new records. Model hooks enforce both.
- Only `challengeStore.js` writes the three challenge collections, with one exception: the worker sets `validatedAt` once, through `recordValidation` (`@proofwork/shared/validation`, P8-6). Every admin write on an existing challenge calls `guardChallenge` first with the `revision` the caller sent.
- Non-admins get test data only through `publicExamples()`, and responses only from `studentSerializers.js`. **Add every new student or employer endpoint to `hiddenData.leak.test.js`.**
- Publishing writes each tagged skill with `lockActiveSkill` (last), as claiming does.
- Challenge collections hold no user ids. Audit entries carry ids and numbers, never challenge text or test data.
- Real content lives in git-ignored `content/`; never commit it. Only demo content (`scripts/seed/challenges-demo/`) is in git. The loader never deletes and never replaces work done in the app.

## Submissions (docs/submission-lifecycle.md)

- What was sent never changes. Processing fields change only through the conditional updates in `@proofwork/shared/submissions`; never reset `claims` or `faults`, never upsert. A verdict is written only by `settleSubmission`, with its evaluation, in one lease-fenced transaction.
- MongoDB is the truth, Redis a wake-up. Job payload is `{submissionId}` only; deliver with `ensureEvaluationJob` / `deliverEvaluationJob`. Every BullMQ producer `Queue`, the email one included, comes from `createRecoveringQueue` (one whose set-up failed stays broken).
- At most 10 claims and 3 faults (P8-5). A fault counts only if the sandbox passes a full check afterwards; shutdown, lease loss and outages add none.
- Source code goes to its owner's detail view and nowhere else: not logs, Redis, errors, history, or any other role. Sanitize database errors around writes.
- Submitting pins the version the student named and guards the account, not the challenge. An overlapping archive doesn't invalidate it, by decision (P7-7, pinned in `submissions.races.test.js`): add no challenge write guard.
- Unsubmitted code lives in `draftStore.js` (memory only). The state badge is `SubmissionStateBadge`, the verdict badge `VerdictBadge`.

## Code execution (docs/execution-security.md)

- **Local development only** (P8-1). Never remove the `NODE_ENV=production` refusal, expose execution, or run student code anywhere but a gVisor container in the `proofwork-sandbox` VM. No `child_process`, `eval` or `vm` in runtime code; only `worker/src/sandbox/` talks to Docker. `noExecution.test.js` enforces this.
- Layers: `sandbox/` states facts → `execution/` classifies (throws on platform failures) → `evaluation/` and `validation/` judge and record. Only the last two may read source, test data or solutions.
- A platform failure is never a verdict. A new classification needs positive evidence that the submission caused it.
- Changing a limit, a container setting, the runner, the image or the VM is a security change: it needs approval, `npm run sandbox:verify`, and an updated execution-security.md. Rebuilding the image changes `SANDBOX_IMAGE`.
- Hidden tests: students get counts and the verdict only. Never show a hidden test's output, timing, memory or exit code (a program chooses them).
- Changing the comparison or anything that could judge a program differently: new `COMPARISON` name or `EVALUATOR_VERSION`.
- One execution worker, one container at a time (P8-9).

## Evidence (docs/evidence-rules.md)

- Released rules files are never edited: a change is a new version, applied only by an audited recalculation.
- Anything that stores or changes a result marks the student in the same transaction (`markEvidenceDue`). Rows are replaced whole, never incremented. The loop never creates a state.
- Employers get `candidates.serializers.js` only: passed challenges, never submissions, attempts, verdicts, scores, email or code. Visibility is checked live.
- Anything that retires a skill records `retiredAt` and `availabilityAtRetirement` and marks everyone due (`seedSkills`).
- No manual way to set a status, for anyone.

## Shortlist and notes (docs/api-contracts.md §11)

- Every query filters by the `orgId` of the verified membership. Every write goes through `asActiveMember` (`shortlist.access.js`: `guardOrg`, re-check, `guardActiveUser`).
- A candidate who isn't discoverable is only `{studentId, available: false, savedAt}`, and their notes are unreachable. Check live.
- Note text goes to members of its organization and nowhere else: not students, public or candidate responses, logs or errors.
- No scores, ranking or "best candidate" in comparison.

## Administration (docs/api-contracts.md §12, auth-design §5.1)

- Only `auth.changeAccountStatus` suspends or reactivates, and it never matches an administrator. No endpoint changes a role.
- Admin responses are allow-lists. A new audit detail is invisible until added to `AUDIT_DETAILS`; never add free text that could hold notes, code or test data.
- The audit log is read only. A reason about a person (target type `USER`) is redacted when they delete their account.
- Operations: an unreadable part is `null`, never zero; no host, credential or environment values. The heartbeat schema (`heartbeatSchema`) is strict.
- A full rebuild only marks students (`@proofwork/shared/evidence`); it never calculates or sets a status.

## AI skill guidance (docs/api-contracts.md §14)

- Advisory only. AI output never writes to evidence, submissions or evaluations, and never decides a status, score or ranking.
- Only `insights/modelInput.js` builds what is sent (an allow-list): no name, email, profile text, ids, statements, code or notes. Sending anything new needs approval and a new `INSIGHT_LIMITS.CONSENT_VERSION`.
- Model output is untrusted: `modelOutput.js` accepts it whole or not at all; render it as plain text. Change `PROMPT_VERSION` with the prompt or schema.
- Only `insights/provider/` calls a provider. Never log prompts, answers or provider error messages. No real calls in tests.

## Transaction and data invariants

- Multi-document writes use `withTransaction()` (`backend/src/lib/transaction.js`); the callback must be safe to run twice.
- Any transaction that **creates or overwrites a user's data** calls a guard from `lib/userGuard.js` first (they increment `users.dataVersion`), so it can't race account deletion: `guardActiveUser`; `lockUser` for sign-in and password changes (matching the verified `passwordChangedAt`); `guardAccountByEmail` when recording someone's address (invitations).
- Every transaction that changes an organization, its members or its invitations calls `guardOrg` first, re-checks the caller's role, and keeps at least one owner.
- `studentProfiles.claimedSkillsCount` changes only together with the claim insert or delete, and the insert only after a conditional increment below 30. Never write it from input. Repair: `npm run db:reconcile-claims` (API stopped).
- A claim transaction ends with `lockActiveSkill` (`lib/skillGuard.js`: bumps `skills.claimVersion` only while `ACTIVE`), so no claim commits after a retirement. Anything that retires a skill must write the skill document.
- `users.fullName` is the only copy of a name.
- Account deletion is a hard delete (R5). **A new collection holding personal data adds a step to `ACCOUNT_DELETION_STEPS`** and extends the no-leftovers test.
- Account deletion is authorized by the password it verified (R7): it revokes sessions and removes the user only while `passwordChangedAt` is unchanged. Anything that changes a password must set `passwordChangedAt`. Only one overlapping deletion succeeds: the `user` step must stay last and must throw when it removes nothing (P5-17).
- Services receive `clock` and use `clock.now()`, never `new Date()`, so time-based behaviour stays testable.

## Frontend conventions

- Feature folders under `frontend/src/features/`; API calls in each feature's `api.js` through `src/services/http.js` (the only axios client). Auth state only from `useAuth()`.
- Loading with `useResource` (ignores stale responses), forms with `useSubmit` or `EditableSection`, unsaved work guarded by one `useUnsavedChanges` per page (and `confirmDiscard()` before sign-out).
- Rules copied from the server (links, limits) must stay covered by `rules.parity.test.js`.
- Challenge text becomes markup only through `components/Markdown.jsx`: add no plugin that parses HTML. Challenge pages load on demand (`app/challengePages.jsx`).
- Send list parameters as repeated keys (`paramsSerializer` in `features/challenges/api.js`).

## UI design system

- **Light theme only.** Tailwind v4 tokens in `src/styles/index.css`: `canvas` #F6F7F9, `surface` #FFFFFF, `elevated` #EEF0F4, `line` #E1E4EA, `control` #858D9C (input and switch borders), `fg` #1A1F2B, `muted` #525B6B, `on-accent` #FFFFFF, `accent` #4338CA, `accent-2` #6D28D9, `success` #166534, `warning` #8A4B06, `danger` #B42318. Use the names, never hex values; a changed colour must pass `styles/tokens.test.js` (contrast). Font: Inter. Icons: Lucide.
- Buttons, fields and panels get their classes from `components/styles.js` (`buttonClass`, `fieldClass`, `CARD`); a link that looks like a button uses `buttonClass`.
- Shell: `layouts/AppLayout.jsx`, a sidebar from `lg` and a menu button below it, with one copy of the links. Each role's links are in `layouts/navigation.js` (convenience only, never authorization). Page content is `max-w-4xl` unless it needs the width (dashboard, candidate pages, comparison, profile). A page doesn't repeat the sidebar's links. Where a list would be and there is nothing to list, use `EMPTY` from `components/styles.js`.
- Confirmations use `window.confirm`. Typed text that can no longer be saved stays on screen, read only, until discarded; it is never sent or stored (`NotesPanel`).
- A note panel drops saved notes as soon as the server answers 401, 403 or 404 (401 and 403 clear every open panel of that organization), ignores answers to older requests, and shows notes again only when the server sends them. A network or server error clears nothing. A session that really ends redirects to sign-in, which discards typed note text; that is a decided privacy rule, so add no draft storage.
- When an action removes or disables the focused control, say where focus goes (`NotesPanel`, `LifecyclePanel`, `SubmitPanel`, `AuthCard focusTitle`); after navigation `AppLayout` moves lost focus to the content.
- A form that validates uses `components/Form.jsx`, which moves focus to the first invalid field (or back to the pressed control for an alert); an action outside a form uses `useErrorFocus`. Give every field its error through the shared field components, and add no second live region for it.
- Every route has a `handle.title` of fixed text (`app/router.jsx`): no names or content.
- Content that arrives after a page is drawn keeps its place (dashboard header line, admin counts), and an unknown number is never zero.
- Touch targets are at least 44 px on coarse pointers (`pointer-coarse:min-h-11` in `components/styles.js`, the `pointer: coarse` rules and `data-touch` in `styles/index.css`); links inside a sentence are the exception.
- Challenge Markdown is plain CommonMark: tables are not supported and show as text. Adding them needs a new dependency, so approval.
- The public landing page states only what is built, and shows no service health.
- A production build logs only an error's name (`app/errorLogging.js`).
- Reuse `components/`: VerdictBadge (the only place a verdict gets a label and colour), Button, TextField, PasswordField, TextArea, Select, Switch, Section, EditableSection, Detail, ExternalLink, Alert, Spinner, ErrorState, Avatar, EvidenceStatusBadge (the only place an evidence status gets a label and colour), OrgStatusBadge (the same for organization status), ChallengeStatusBadge, DifficultyBadge, Markdown, CodeBlock.
- Professional and calm: no gradients, neon, glassmorphism, decorative charts, empty cards or pill clutter. Every screen has loading, empty and error states, works at 390 px, and is keyboard-usable with accessible names.

## Testing requirements

- Tests are part of each change (Vitest beside the code). Cover authorization, validation, privacy and concurrency, not only the happy path.
- Backend: `buildTestApp()` / `createClient()` / `signUp()` (`backend/src/test/helpers.js`): in-memory replica set, fake email queue, controllable clock. `app.js` takes injected dependencies; `server.js` wires real ones. Integration tests (`*.int.test.js`) use the `redis-test` container.
- Frontend: `installFakeBackend()` / `installStudentBackend()` / `installOrganizationBackend()` / `installStudentChallenges()` / `installAdminChallenges()` + `renderApp()` (`src/test/`).
- Races: force the order with `interleave()` (`backend/src/test/interleave.js`) rather than relying on repeated runs.
- Sandbox behaviour is proven only against the real VM (`worker/test/exec/`); the fake Docker daemon and scripted sandbox in `worker/src/test/` prove nothing about isolation.
- End-to-end: Playwright in `e2e/` against the real stack.

## Commands

```bash
npm run setup:env                              # create .env files with generated secrets (never overwrites)
npm run infra:up | infra:down | infra:status   # local MongoDB + Redis (Colima must be running)
npm run db:indexes                             # create indexes (required in production); -- --check reports, -- --drop-stale also drops
npm run backup -- create | check | verify | restore   # encrypted MongoDB backups; env only, never .env (backup-recovery.md)
npm run db:quarantine-restore -- --confirm <db>       # on a RESTORED database only: withdraws sessions, tokens, links
npm run test:scripts                           # tests of the backup tool
npm run seed:skills                            # load/update the skill taxonomy
npm run seed:challenges -- --dir <folder>      # load challenge files; real content is in git-ignored content/
npm run db:reconcile-claims                    # repair claim counters (API stopped)
npm run evidence:rebuild [-- --student <id>]   # mark evidence for recalculation (worker calculates)
npm run admin:create -- --email x@y.z          # the only way to create an admin (S7)
npm run dev:backend | dev:worker | dev:frontend
npm run lint && npm run format:check && npm test && npm run build -w frontend
docker compose --profile test up -d redis-test && npm run test:integration
npm run test:e2e                               # real stack on :4100/:5174, db proofwork_e2e
npm run sandbox:up | sandbox:build | sandbox:verify | sandbox:down   # the code-execution VM
npm run test:exec                              # real sandbox tests (VM, image, redis-test)
npm run test:e2e:exec                          # grading journeys with the real sandbox
```

Node 26, ES modules, JavaScript + JSDoc. Install with `npm install <pkg> -w <app>`. npm 11 blocks dependency install scripts by default; `fsevents`, `argon2`, `msgpackr-extract` and `mongodb-memory-server` are denied on purpose (their prebuilt binaries work). Review new entries with `npm install-scripts ls` before approving any.
