# Deployment

Budget: **₹0 initially (S4).** Local development is the first target. No paid service is required to build or test any phase. Production is planned now but deployed only when the requirements below are met.

## 1. Local development stack (the initial target)

| Process | How it runs | Port |
|---|---|---|
| MongoDB 7 (single-node replica set `rs0`) | `docker compose up mongo` | 27017 |
| Redis 7 (`noeviction`, password) | `docker compose up redis` | 6379 |
| Redis for tests | `docker compose up redis-test` | 6380 |
| API | `npm run dev -w backend` (`node --watch`) | 4000 |
| Worker (both roles) | `npm run dev -w worker` with `WORKER_ROLES=execution,jobs` | — (no inbound port) |
| Frontend | `npm run dev -w frontend` (Vite, proxies `/api` → 4000) | 5173 |
| E2E stack (Playwright starts it) | `npm run test:e2e`: API, frontend, worker without a sandbox; `npm run test:e2e:exec`: the grading journeys, with the sandbox. Database `proofwork_e2e` (dropped, re-indexed and seeded each run; tests create their own administrators), Redis db 1 | 4100, 5174 |
| Sandbox VM and image (optional; §9) | `npm run sandbox:up`, `npm run sandbox:build` | no port; its Docker socket only |

**Prerequisites (all free):**
- Node 26 LTS (see `.nvmrc`).
- Docker Desktop (free for personal use) **or** Colima.
- The machine needs about 4 GB free RAM for Docker.
- Only for code execution: an Apple Silicon Mac and Lima 2.3 or newer, with 2 GB more RAM (§9).

**Start everything:** `npm run infra:up`, then in three terminals `npm run dev:backend`, `npm run dev:worker` and `npm run dev:frontend`. Each app runs on its own; see the root README.

**First-time order:** `npm install` → `npm run setup:env` → `npm run infra:up` → `npm run db:indexes` → `npm run seed:skills` → `npm run admin:create -- --email you@example.com`. Optionally load challenges (§7).

**First admin:** `npm run admin:create -- --email you@example.com` (password prompted, hidden).

**Indexes:** run `npm run db:indexes` at first setup and after every model change, in every environment. Outside production the API also creates missing indexes when it connects (it never drops or replaces one); in production it only reports them. Uniqueness guarantees depend on them (database-design §5).

**Skills:** `npm run seed:skills` loads the taxonomy from `backend/src/scripts/seed/skills.data.js`. Safe to repeat; never deletes.

**Challenges:** `npm run seed:challenges -- --dir <folder>` loads challenge files (§7).

**Claim counters:** `npm run db:reconcile-claims` recomputes `claimedSkillsCount` from the claim records (database-design §2.6a). A fresh database doesn't need it. Run it with the API stopped.

**Updating an existing checkout to Phase 4:** `npm install`, `npm run db:indexes`, `npm run seed:skills`, then `npm run db:reconcile-claims` if the database already held student profiles.

**Updating to Phase 5 (organizations):**
1. `npm install` (no new dependencies).
2. `npm run db:indexes`. It adds the indexes of `organizations`, `organizationMembers`, `organizationInvites` and two on `auditLogs`. It drops nothing.
3. Restart the **worker first, then the API**: an older worker rejects the new email job types, which would fail and be discarded.
4. To try the review page, create an admin (below).

No data migration is needed: existing users, sessions, tokens, profiles and claims are unchanged, older audit entries simply lack the new optional fields, and jobs queued by the earlier version are still valid. The per-address email counters start from zero once.

**Updating to Phase 6 (challenges):**
1. `npm install` (adds `react-markdown` to the frontend).
2. `npm run db:indexes`. It adds the indexes of `challenges`, `challengeVersions` and `challengeTestCases` (8 in all) and drops nothing.
3. Restart the API and the worker.
4. Optionally load content (§7).

No data migration is needed: the collections are new, and existing data is unchanged.

**Email:** `EMAIL_TRANSPORT=console`. Emails, including their single-use links, are printed to the **worker terminal**. They go straight to stdout, not through the logger. The jobs worker needs the same `JOB_PAYLOAD_KEY` as the API.

The worker runs as a host process. It talks only to the sandbox VM's Docker, through `SANDBOX_DOCKER_SOCKET`, never to the developer's ordinary Docker.

## 2. Environments and configuration

| File | Purpose |
|---|---|
| `backend/.env.example`, `worker/.env.example`, `frontend/.env.example` (committed) | Every variable for that app, documented, with fake values |
| `backend/.env`, `worker/.env`, `frontend/.env` (git-ignored) | Local values |
| Platform secret stores | Production |

Each app validates its own env with zod at startup. Key variables:

```text
# implemented (Phases 2–8)
backend:  NODE_ENV, LOG_LEVEL, API_PORT, FRONTEND_URL, MONGODB_URI, REDIS_URL,
          JWT_ACCESS_SECRET, CSRF_SECRET, TOKEN_HMAC_SECRET, JOB_PAYLOAD_KEY,
          COOKIE_SECURE, TRUST_PROXY
worker:   NODE_ENV, LOG_LEVEL, WORKER_ROLES, REDIS_URL, MONGODB_URI,
          JOB_PAYLOAD_KEY, APP_BASE_URL, EMAIL_TRANSPORT=console, EMAIL_FROM,
          SWEEP_INTERVAL_MS (jobs role; default 15000),
          SANDBOX_DOCKER_SOCKET, SANDBOX_IMAGE (execution role; both or neither;
          refused when NODE_ENV=production)
frontend: VITE_API_BASE_URL (public!), API_PROXY_TARGET (dev server only)

# later phases
MONGODB_URI_EXECUTION, RESEND_API_KEY (EMAIL_TRANSPORT=resend),
ACTIVE_RULES_VERSION=v1
```

## 3. Production architecture (target, not yet deployed)

```text
            app.<domain> (static, CDN) ─────┐
                                            ▼ HTTPS
Browser ──────────────► api.<domain>  (API container)  ──► MongoDB Atlas
                                │                     ──► Managed Redis (TLS)
                                │                              ▲
                     Jobs worker (same host as API)  ──────────┤
                                                               │ outbound only
               Isolated Linux host: Execution worker + Docker + gVisor (not approved yet)
```

| Component | Zero-cost option (demo) | Real-traffic option |
|---|---|---|
| Frontend | Free static hosting (Cloudflare Pages / Netlify / Vercel hobby) | same |
| API + jobs worker | Free container tier on a PaaS (it sleeps when idle; fine for a demo) | Paid always-on instance |
| MongoDB | Atlas M0 (free, 512 MB) | Atlas M10+ (backups, alerts) |
| Redis | A free managed tier, **only if** it supports `noeviction` and BullMQ's command volume; otherwise a paid tier | Paid managed Redis |
| Email | Resend free tier | Resend paid |
| Execution worker | **None** (submissions stay queued) | Dedicated Linux host with gVisor, after the checklist in execution-security §8 |
| Domain | none needed for a demo on platform subdomains\* | Purchased domain, `app.` + `api.` subdomains |

\*Without a shared parent domain, the frontend and API sit on different sites. `SameSite=Lax` cookies would then not be sent. A demo without a domain therefore has to serve the API **through the frontend host** (a rewrite or proxy of `/api/*` on the static host), which keeps it same-origin. This is decided at Phase 14 (see open-decisions D-later-1).

**Not acceptable for code execution:** free-tier VMs whose terms or isolation aren't suited to running arbitrary code, serverless platforms (no Docker daemon, no gVisor), or running the sandbox on the API host.

## 4. Production deployment steps (Phase 14 outline)

1. Buy a domain. Set up DNS for `app.` and `api.`; HTTPS via the platform or Let's Encrypt.
2. Create the Atlas project and cluster. Create database users: `api` (readWrite) and `execution` (custom role). Set up an IP access list.
3. Provision managed Redis with TLS and `noeviction`.
4. Deploy the API: run `npm run db:indexes` and `npm run seed:skills`, then start. Health check: `/api/health/ready`.
   - Set **`TRUST_PROXY` to the exact number of reverse proxies** in front of the API. Too low and every visitor shares one rate-limit bucket; too high and clients can spoof their IP.
   - Proxies, CDNs and log tools in front of the API **must not record the `X-Profile-Token` header** (or cookies). Don't cache `/api/public/*` or `/api/admin/*`.
   - Proxies must **allow request bodies up to 5 MB on `/api/admin/challenges`** (test cases), and need not allow more than 100 KB elsewhere.
   - When upgrading a database that already holds profiles, run `npm run db:reconcile-claims` before starting.
   - Load challenge content with the loader from the private content folder (§7); never ship it in an image or repository.
5. Deploy the jobs worker (`WORKER_ROLES=jobs`). On an upgrade, deploy it **before** the API, so it understands every job the API can queue.
6. Deploy the frontend with `VITE_API_BASE_URL`. The static host must serve `index.html` for every app path (including `/p` and `/invite`), should send `Referrer-Policy: no-referrer`, and must not add third-party scripts: those two pages hold a secret in memory. Nothing in front of the API may record request bodies (they carry passwords and invitation tokens). If the API is on another origin, `FRONTEND_URL` must match it for the browser to send `X-Profile-Token`.
7. Smoke test without an execution worker: a submission is stored and stays queued.
8. **Only after the execution checklist passes** (execution-security §8): provision the host, install Docker and gVisor, build and pin the image, start the execution worker. Removing the evaluator's refusal of `NODE_ENV=production` is part of that approval.

## 5. Logging and monitoring

- `pino` JSON logs with `requestId`/`jobId`. Passwords, tokens (including the `x-profile-token` header), cookies, source code and test data are never logged (redaction paths are configured).
- Health endpoints for liveness and readiness.
- Admin evaluation monitor (queue depth, failure rate).
- Production: the platform's log drain + uptime checks. Alerts on INTERNAL_ERROR rate > 5 % per 15 min and on queue wait > 2 min.

## 6. Data retention and deletion

These follow R5: delete for real, and treat pseudonymized data as personal data.

| Data | Retention | On account deletion |
|---|---|---|
| Application records (MongoDB), including profile, claims and the public-link hash | While the account exists | Hard-deleted in one transaction (database-design §4). The public link stops working at once. Only identifier-free aggregate counters remain |
| Email jobs (Redis) | Until processed (`removeOnComplete` / `removeOnFail`) | Jobs for a deleted user are dropped when they run. Payloads never hold an address or plaintext token |
| Organizations, memberships | While they exist | Membership removed; the organization is deleted with its only member (database-design §4) |
| Invitations (hold the invited address) | Removed by the database 30 days after they expire | Invitations to the deleted address are deleted; the person's id is cleared from others |
| Rate-limit and email-cap counters (Redis) | Their window: at most 24 hours (invitations per organization), otherwise ≤ 1 hour | Keys hold an IP address, a keyed hash of an email, or a user or organization id, never a raw email; they expire on their own |
| Application logs | **30 days** in production; local logs are the developer's | May contain a user id (never emails, passwords or tokens: redaction tests G-01). They expire with the retention period |
| Backups (production, Phase 14) | **≤ 30 days** | A **deletion ledger** of HMAC-hashed user ids is kept for the same 30 days. After any restore, the ledger's deletions are re-applied before the restored database serves traffic. The ledger is then purged |
| Audit log | Indefinite | `ACCOUNT_DELETED` entries hold no user id or email. Organization entries lose the person's id, and their free-text review reasons when the organization is deleted (database-design §2.19). Reasons of organizations that still exist are kept |
| Skill evidence and its state | While the account exists; recalculable from submissions | Hard-deleted |

The jobs worker must run for evidence to update (`EVIDENCE_INTERVAL_MS`, default 2000 ms). After deploying Phase 9, run `npm run db:indexes`, then `npm run evidence:rebuild` once for results stored earlier.

Atlas M0 (the free tier) has no backups, so the ledger is only needed once a paid tier with backups is used.

## 7. Challenge content

**Files.** `npm run seed:challenges -- --dir <folder> [--new-version]` loads one folder per challenge (format: `backend/src/modules/challenges/contentFiles.js`). Run `npm run seed:skills` first. Everything is checked before anything is written. New addresses are created and published; running again changes nothing. With `--new-version`, changed files become a new version, only for challenges whose current version was loaded from files. Drafts, archived challenges and versions published in the app are never touched, and nothing is deleted.

**Backup.** Real content (hidden tests and reference solutions) lives in `content/`, which Git ignores (P6-3). **Git does not protect it: keep your own private backup**, for example an encrypted copy outside the project folder. The database holds the loaded versions, but not the files. The committed demo content (`backend/src/scripts/seed/challenges-demo/`) is public by design.

**After an interrupted load** (a crash, a closed terminal, a lost connection), the published data is intact, but a draft may be left behind. The loader doesn't remove it later, because it can't tell it from someone's work:

| The next run reports | What was left | To recover, in the admin pages |
|---|---|---|
| `skipped  … An unpublished draft already uses this address.` | A new challenge, never published, possibly missing tests | Manage challenges → status *Draft* → open it → check it isn't something being written by hand → **Delete challenge** → run the loader again |
| `skipped  … Someone is drafting a new version in the app.` (with `--new-version`) | A draft of the next version; students still see the previous one | Open the challenge → check the draft is the half-loaded one → **Discard draft** → run the loader again with `--new-version` |

Only a never-published challenge can be deleted and only a draft discarded, so neither step can remove a published version.

## 8. Submissions: operation and recovery (Phase 7)

**Upgrading to Phase 7:** `npm install`, `npm run db:indexes` (adds the `submissions` indexes and drops nothing), then restart the **worker before the API**. Optionally add `SWEEP_INTERVAL_MS` to `worker/.env`. No data migration.

**What to expect without a sandbox.** Submissions stay `QUEUED`, and one job per queued submission waits in the `evaluation` queue. The jobs worker re-checks each one, soon after delivery at first and then every 5 minutes. A sweep handles up to 1,000 due submissions, so beyond about 15,000 waiting the re-checks come further apart (oldest first).

**The jobs worker must be running** for recovery. Without it, submissions are still stored and delivered by the API when possible.

| Symptom | Check | Action |
|---|---|---|
| `503` when submitting | Redis (`/api/health/ready`) | Restore Redis. Nothing was stored; students resend |
| "Submission not queued yet" in the API log | Redis | None: the sweep delivers it |
| "Could not queue a submission" in the worker log | Redis | None: retried every sweep. No claim is used |
| Redis was wiped or replaced | — | None: jobs are rebuilt from MongoDB, within 5 minutes unless the backlog is very large |
| Queued submissions have no job | jobs worker running? | Start it. To deliver at once, set `dispatch.nextAttemptAt` to the past |
| A request that sends email doesn't answer | Redis away since the API started, or since a failed queue set-up | Restore Redis: the waiting email is then queued once. No restart |
| "Submission sweep failed" | MongoDB | Restore it; the next run continues |
| "Database indexes could not be prepared" | the named model | Run `npm run db:indexes` after fixing the data or index it names |
| Submissions in `INTERNAL_ERROR` | worker logs by `submissionId`; `failure.reason` | Fix the cause; students can retry |

Never edit what was sent in a submission, never reset `claims` or `faults`, and never write a verdict by hand. Logs identify submissions by id only.

**Back up MongoDB, not Redis.** Redis can be rebuilt; MongoDB can't.

## 9. Code execution: setup and operation (Phase 8, local only)

**Upgrading to Phase 8:**
1. `npm install` (no new dependencies).
2. `npm run db:indexes`: adds the indexes of `evaluations` and `challengeValidations`; drops nothing.
3. Restart the **worker before the API**. Existing submissions need no migration (`faults` starts at 0).

Without the next steps nothing changes: submissions are stored and stay queued.

**First-time sandbox set-up** (Colima or Docker Desktop running):

```bash
npm run sandbox:up       # creates and starts the VM; first run downloads about 0.5 GB
npm run sandbox:build    # builds the image, copies it into the VM, prints two settings
# put the two printed lines in worker/.env, and make sure MONGODB_URI is set there
npm run sandbox:verify   # proves the controls on your machine (a few minutes)
npm run dev:worker
```

On start the worker checks the VM and compiles a test program, then takes work. It validates every published version it hasn't checked; submissions are graded only against validated versions.

| Command | Does |
|---|---|
| `npm run sandbox:up` / `sandbox:down` | Start or stop the VM |
| `npm run sandbox:build` | After changing the Dockerfile or runner. **The image id changes**: update `SANDBOX_IMAGE`; versions are checked again |
| `npm run sandbox:verify` | The exec test suite against the VM (it stops and starts Docker inside the VM) |
| `limactl delete proofwork-sandbox` | Remove the VM; needed after changing `vm.yaml` |

Run **one** execution worker: it runs one container at a time, and the VM's memory is sized for that.

| Symptom | Check | Action |
|---|---|---|
| "The sandbox can’t be used; evaluation is paused" | `reason` in the log; `limactl list` | `npm run sandbox:up`; if the image changed, update `SANDBOX_IMAGE`. No claims are used meanwhile |
| Submissions stay queued while others are graded | the version's validation in the admin pages | Fix the reference solution or tests by publishing a new version |
| "A version couldn’t be checked" repeatedly | the code in the log | A platform problem; it is retried each minute |
| "Removed containers that were left behind" | — | None: left by a stopped worker |

Old images stay in the VM after rebuilding. To reclaim space, delete the VM and set it up again.
