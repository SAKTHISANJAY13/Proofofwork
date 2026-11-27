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
| E2E stack (Playwright starts it) | `npm run test:e2e`: API, frontend, worker; database `proofwork_e2e`, Redis db 1 | 4100, 5174 |
| Sandbox image (Phase 8) | `npm run sandbox:build` → `proofwork-sandbox:dev` | — |

**Prerequisites (all free):**
- Node 26 LTS (see `.nvmrc`).
- Docker Desktop (free for personal use) **or** Colima.
- The machine needs about 4 GB free RAM for Docker.

**Start everything:** `npm run infra:up`, then in three terminals `npm run dev:backend`, `npm run dev:worker` and `npm run dev:frontend`. Each app runs on its own; see the root README.

**First admin:** `npm run admin:create -- --email you@example.com` (password prompted, hidden).

**Indexes:** `npm run db:indexes` (development also builds indexes automatically).

**Seed data (Phase 4/6):** `npm run seed` will load skills and challenges from `backend/src/scripts/seed/`.

**Email:** `EMAIL_TRANSPORT=console`. Emails, including their single-use links, are printed to the **worker terminal**. They go straight to stdout, not through the logger. The jobs worker needs the same `JOB_PAYLOAD_KEY` as the API.

The worker talks to Docker through the local socket (`DOCKER_HOST` or the default). It runs as a host process, **not** inside a container with the socket mounted.

## 2. Environments and configuration

| File | Purpose |
|---|---|
| `backend/.env.example`, `worker/.env.example`, `frontend/.env.example` (committed) | Every variable for that app, documented, with fake values |
| `backend/.env`, `worker/.env`, `frontend/.env` (git-ignored) | Local values |
| Platform secret stores | Production |

Each app validates its own env with zod at startup. Key variables:

```text
# implemented (Phase 2–3)
backend:  NODE_ENV, LOG_LEVEL, API_PORT, FRONTEND_URL, MONGODB_URI, REDIS_URL,
          JWT_ACCESS_SECRET, CSRF_SECRET, TOKEN_HMAC_SECRET, JOB_PAYLOAD_KEY,
          COOKIE_SECURE, TRUST_PROXY
worker:   NODE_ENV, LOG_LEVEL, WORKER_ROLES, REDIS_URL, MONGODB_URI,
          JOB_PAYLOAD_KEY, APP_BASE_URL, EMAIL_TRANSPORT=console, EMAIL_FROM
frontend: VITE_API_BASE_URL (public!), API_PROXY_TARGET (dev server only)

# later phases
MONGODB_URI_EXECUTION, CURSOR_HMAC_SECRET, RESEND_API_KEY (EMAIL_TRANSPORT=resend),
EXECUTION_ENABLED, EXECUTION_CONCURRENCY, SANDBOX_IMAGE, SANDBOX_RUNTIME=runc|runsc,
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
               Isolated Linux VM: Execution worker + Docker + gVisor
```

| Component | Zero-cost option (demo) | Real-traffic option |
|---|---|---|
| Frontend | Free static hosting (Cloudflare Pages / Netlify / Vercel hobby) | same |
| API + jobs worker | Free container tier on a PaaS (it sleeps when idle; fine for a demo) | Paid always-on instance |
| MongoDB | Atlas M0 (free, 512 MB) | Atlas M10+ (backups, alerts) |
| Redis | A free managed tier, **only if** it supports `noeviction` and BullMQ's command volume; otherwise a paid tier | Paid managed Redis |
| Email | Resend free tier | Resend paid |
| Execution worker | **None.** `EXECUTION_ENABLED=false` | Dedicated Linux VM with gVisor (see the execution-security.md §7 checklist) |
| Domain | none needed for a demo on platform subdomains\* | Purchased domain, `app.` + `api.` subdomains |

\*Without a shared parent domain, the frontend and API sit on different sites. `SameSite=Lax` cookies would then not be sent. A demo without a domain therefore has to serve the API **through the frontend host** (a rewrite or proxy of `/api/*` on the static host), which keeps it same-origin. This is decided at Phase 14 (see open-decisions D-later-1).

**Not acceptable for code execution:** free-tier VMs whose terms or isolation aren't suited to running arbitrary code, serverless platforms (no Docker daemon, no gVisor), or running the sandbox on the API host.

## 4. Production deployment steps (Phase 14 outline)

1. Buy a domain. Set up DNS for `app.` and `api.`; HTTPS via the platform or Let's Encrypt.
2. Create the Atlas project and cluster. Create database users: `api` (readWrite) and `execution` (custom role). Set up an IP access list.
3. Provision managed Redis with TLS and `noeviction`.
4. Deploy the API: run `npm run db:indexes` once, then start. Health check: `/api/health/ready`.
5. Deploy the jobs worker (`WORKER_ROLES=jobs`).
6. Deploy the frontend with `VITE_API_BASE_URL`.
7. Smoke test with `EXECUTION_ENABLED=false`.
8. **Only after the execution checklist passes:** provision the VM, install Docker and gVisor, pull the pinned image, start the execution worker, then turn on `EXECUTION_ENABLED=true`.

## 5. Logging and monitoring

- `pino` JSON logs with `requestId`/`jobId`. Passwords, tokens, cookies, source code and test data are never logged (redaction paths are configured).
- Health endpoints for liveness and readiness.
- Admin evaluation monitor (queue depth, failure rate).
- Production: the platform's log drain + uptime checks. Alerts on INTERNAL_ERROR rate > 5 % per 15 min and on queue wait > 2 min.

## 6. Data retention and deletion

These follow R5: delete for real, and treat pseudonymized data as personal data.

| Data | Retention | On account deletion |
|---|---|---|
| Application records (MongoDB) | While the account exists | Hard-deleted in one transaction (database-design §4). Only identifier-free aggregate counters remain |
| Email jobs (Redis) | Until processed (`removeOnComplete` / `removeOnFail`) | Jobs for a deleted user are dropped when they run. Payloads never hold an address or plaintext token |
| Rate-limit and email-cap counters (Redis) | ≤ 1 hour (window TTL) | Keys are HMACs, never raw emails; they expire on their own |
| Application logs | **30 days** in production; local logs are the developer's | May contain a user id (never emails, passwords or tokens: redaction tests G-01). They expire with the retention period |
| Backups (production, Phase 14) | **≤ 30 days** | A **deletion ledger** of HMAC-hashed user ids is kept for the same 30 days. After any restore, the ledger's deletions are re-applied before the restored database serves traffic. The ledger is then purged |
| Audit log | Indefinite | `ACCOUNT_DELETED` entries hold no user id or email |

Atlas M0 (the free tier) has no backups, so the ledger is only needed once a paid tier with backups is used.

