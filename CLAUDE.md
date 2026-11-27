# CLAUDE.md — working rules for ProofWork

Read [docs/README.md](docs/README.md) first. The docs are the approved source of truth. [docs/open-decisions.md](docs/open-decisions.md) records every approved decision (E/P/S/D/R IDs). Don't re-ask decided questions, and don't change approved decisions silently.

## How we work

- Work one roadmap phase at a time ([docs/roadmap.md](docs/roadmap.md)): understand → architecture → plan → **wait for approval** → implement only the approved scope → explain → verify → summarize. Never start the next phase on your own.
- The developer is learning. Explain _why_, not just _what_.
- **Never `git commit` or `git push` without explicit instruction.**
- Change approved docs only when explicitly approved. Then edit narrowly; don't rewrite.
- Report verification honestly. Never claim a check passed that wasn't run.

## Hard rules (from the spec and docs)

1. Student code never runs in the API process. Execution belongs only to the worker's sandbox.
2. Hidden test inputs and expected outputs never reach the browser.
3. Submissions never change. Evaluations are only ever added.
4. Evidence is a deterministic, versioned recalculation from stored evaluations. No running counters, no ML.
5. `INTERNAL_ERROR` (infrastructure failure) never counts against a student.
6. Authorize every protected operation on the backend: role + resource. Frontend guards are only for user experience.
7. Validate every input with zod. Use the standard response envelopes (`{data, meta?}` / `{error:{code,message,details?,requestId}}`).
8. No secrets in git. Every frontend `VITE_*` variable is public.
9. No paid service may be a prerequisite for local development, and security is never weakened to fit the budget.
10. Avoid unnecessary dependencies and abstractions.
11. Auth (docs/auth-design.md): never store or log raw tokens or passwords; tokens are stored as hashes; email job payloads carry `userId` + an AES-GCM `sealedToken`, never an address or plaintext token.
12. Account deletion is a hard delete (R5). **Any new collection holding personal data must add a step to `ACCOUNT_DELETION_STEPS`** (`backend/src/modules/users/accountDeletion.service.js`) **and extend the no-leftovers test.**
13. Every new protected route goes into the authorization matrix (`backend/src/test/authzMatrix.test.js`).

## Repo conventions

- npm workspaces: `packages/shared`, `frontend`, `backend`, `worker`. Install with `npm install <pkg> -w <app>`. Mongoose models, enums, queue contracts and crypto helpers live in `@proofwork/shared` (`/models`, `/constants`, `/queues`, `/crypto`); the API and worker both import them.
- Node 26, ES modules (`"type": "module"`), JavaScript + JSDoc.
- Backend modules live in `backend/src/modules/<name>/` as `*.routes.js` → `*.controller.js` → `*.service.js` (+ `*.validators.js`, `*.serializers.js`, `*.test.js`). Keep business logic out of route handlers.
- `backend/src/app.js` builds the app from injected dependencies (env, logger, health checks, email queue, rate-limit Redis, clock); it doesn't listen or connect to any database. Tests use `buildTestApp()` / `createClient()` / `signUp()` from `backend/src/test/helpers.js`: an in-memory MongoDB replica set, a fake email queue and a controllable clock. `server.js` wires the real dependencies.
- Middleware order and guards: `authenticate` → `requireRole(...)` → `requireVerified` (→ `requireActiveOrg` from Phase 5). Services receive `clock` and must use `clock.now()`, never `new Date()`, so time-based behaviour stays testable.
- Multi-document writes go through `withTransaction()` (`backend/src/lib/transaction.js`); the callback must be safe to run twice.
- Expected client errors: `throw new AppError(code, status, message, details)`. Unknown errors become a generic 500.
- Frontend: feature folders under `frontend/src/features/`. Use design tokens from `src/styles/index.css` (`bg-surface`, `text-fg`, `border-line`, …), never raw hex values. Call the API only through `src/services/http.js`, via a feature `api.js`. Auth state comes only from `useAuth()`. Use the shared components (`Button`, `TextField`, `PasswordField`, `Alert`, `Spinner`) and `useSubmit()` for forms. Frontend tests use `installFakeBackend()` + `renderApp()` from `src/test/`.
- Tests: Vitest beside the code (`*.test.js(x)`).

## Commands

```bash
npm run setup:env                              # create .env files with generated secrets (never overwrites)
npm run infra:up | infra:down | infra:status   # local MongoDB + Redis (Colima must be running)
npm run db:indexes                             # sync indexes from the shared models
npm run admin:create -- --email x@y.z          # the only way to create an admin (S7)
npm run dev:backend | dev:worker | dev:frontend
npm run lint && npm run format:check && npm test
docker compose --profile test up -d redis-test && npm run test:integration
npm run test:e2e                               # Playwright, real stack on :4100/:5174, db proofwork_e2e
```

npm 11 blocks dependency install scripts by default. `fsevents`, `argon2`, `msgpackr-extract` and `mongodb-memory-server` are denied on purpose (their prebuilt binaries work; the test MongoDB downloads on first use). Review new entries with `npm install-scripts ls` before approving any.
