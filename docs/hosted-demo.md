# Hosted demo (free tier): preparation

> **Status: prepared, not deployed, not verified on any provider.** This document describes what the repository now contains so a demo can be hosted for free. Nothing has been created at Vercel, Render, MongoDB Atlas or Upstash. Section 7 lists the checks that can only be made once those accounts exist; every one of them is **NOT TESTED**.

This is a portfolio demo, not a release. [release-readiness.md](release-readiness.md) still describes what a real launch needs, and nothing here changes it.

## 1. Decisions (approved)

| Decision | Choice | Why |
|---|---|---|
| Hosting | Vercel (frontend) + Render free web service (API and jobs worker) + MongoDB Atlas free + Upstash Redis free | ₹0, and every part is replaceable |
| Code execution | **Off when hosted.** Real grading is shown locally (Lima + gVisor) | The sandbox is approved for local development only (P8-1, [execution-security.md](execution-security.md)). No free host can provide the isolation |
| Demo credentials | Kept **outside** the repository and shared separately | A public repository must not hold working passwords |
| Provider accounts | Created by the project owner, not by tooling | Billing and identity stay with the owner |

## 2. Shape

```
Browser ──https──▶ Vercel (static React app, rewrites /api/*)
                      │  same origin for the browser
                      ▼
                   Render web service  (one container, deploy/launcher.mjs)
                      ├─ API         backend/src/server.js
                      └─ jobs worker worker/src/index.js   (WORKER_ROLES=jobs only)
                      │
          ┌───────────┴───────────┐
          ▼                       ▼
   MongoDB Atlas (free)     Upstash Redis (free)
```

- **Why one container.** Render's free plan has no background workers, so the jobs worker (recovery sweeps, evidence recalculation, email jobs) shares the web service. It is a separate process, not a thread: each keeps its own shutdown path.
- **Why the rewrite.** The auth cookies are host-only and CSRF is a double-submit cookie ([auth-design.md](auth-design.md)). They work only if the browser sees the app and `/api` on one origin. `frontend/vercel.json` forwards `/api/*` to Render, so the browser never talks to Render directly and no CORS or cross-site cookie is involved.
- **What is not here.** The execution worker, the sandbox VM, an email provider and an AI provider. The launcher refuses to start if any is configured.

## 3. What was added

| File | Purpose |
|---|---|
| `Dockerfile`, `.dockerignore` | Node 26 image of the API and the jobs worker. Production dependencies only; no sandbox, no Docker client, no compiler. Runs as the unprivileged `node` user. `.dockerignore` keeps every `.env` file, `.git` and real challenge content out of the image |
| `deploy/launcher.mjs` | Starts both processes. Forces `WORKER_ROLES=jobs`; refuses `execution` and any `SANDBOX_*` setting; maps Render's `PORT` to `API_PORT`; forwards `SIGTERM`/`SIGINT` to both and waits (20 s, then kills); if either process dies, stops the other and exits non-zero so Render restarts both |
| `deploy/hosted.env.example` | Every setting the container needs, with placeholders only |
| `frontend/vercel.json` | The `/api` rewrite, the single-page-app fallback, and basic headers |
| `frontend/src/config/hosting.js`, `SubmitPanel.jsx` | `VITE_CODE_EXECUTION=disabled` makes the submit panel explain that execution is off and show no form |
| `backend/src/scripts/seedDemoAccounts.js` | Creates pre-verified student and employer accounts from JSON on stdin (section 5) |

The launcher is deployment tooling and lives in `deploy/`, outside `backend/src`, `worker/src` and `packages/shared/src`. That matters because `noExecution.test.js` forbids `child_process` in those runtime folders. The launcher uses it only to start two fixed commands and never touches student code.

## 4. Deploying (when the accounts exist)

Do these in order. Nothing is done for you.

### 4.1 MongoDB Atlas

1. Create a free cluster. Atlas free clusters are replica sets, which the app needs for transactions (check 3 below confirms it).
2. Create a database user (password authentication) with read/write on database `proofwork`. Use a long random password.
3. **Network access.** Render's free plan has no fixed outbound addresses, so Atlas must allow `0.0.0.0/0`. This is a real trade-off: the database is reachable from anywhere and is protected only by TLS and the user's password. Keep that password strong and unique, and delete the cluster after the demo.
4. Copy the `mongodb+srv://` connection string into `MONGODB_URI` (path `/proofwork`).

### 4.2 Upstash Redis

1. Create a free database. Use the `rediss://` (TLS) address and its password for `REDIS_URL`.
2. The queue library polls Redis constantly and the free plan has a monthly command allowance. See check 4.

### 4.3 First-time data (run from your own machine, once)

Production refuses to start if indexes are missing ([deployment.md](deployment.md) §2a). Put the real settings in a file **outside** this repository (for example `~/proofwork-demo.env`, copied from `deploy/hosted.env.example`), then:

```bash
set -a; source ~/proofwork-demo.env; set +a
npm run db:indexes
npm run seed:skills
npm run seed:challenges -- --dir backend/src/scripts/seed/challenges-demo
npm run admin:create -- --email <you>@<domain> --i-know     # prompts for the password
```

These connect to the live database, so run them only once Atlas exists and you have read the commands.

### 4.4 Render

1. New Web Service from this repository, runtime **Docker**, free plan. Render builds the root `Dockerfile`.
2. Add every variable from `deploy/hosted.env.example` in Render's environment settings. Generate fresh secrets (the file shows how). Never commit them.
3. Health check path: `/api/health`.
4. Note the service URL, for example `https://proofwork-api.onrender.com`.

### 4.5 Vercel

1. Import the repository. Set **Root Directory** to `frontend`. `frontend/vercel.json` sets the install and build commands (the install runs from the repository root because the lockfile is there).
2. In `frontend/vercel.json`, replace `REPLACE-WITH-RENDER-SERVICE.onrender.com` with the Render host. (This is a commit you make; it is not done here.)
3. Environment variable for the build: `VITE_CODE_EXECUTION=disabled`. The build **fails** on Vercel without it (`frontend/src/config/hostedBuildGuard.js`, keyed on Vercel's own `VERCEL` variable), so a forgotten setting cannot ship a submit form. Local builds and the dev server are unaffected. Leave `VITE_API_BASE_URL` unset (the default `/api` is correct).
4. `FRONTEND_URL` and `APP_BASE_URL` on Render must equal the production address Vercel serves, exactly. **Preview deployments have different addresses and will not work**; share only the production URL.

### 4.6 After the first start

Seed the demo accounts (section 5), then run the checks in section 7.

## 5. Demo accounts (credentials never in Git)

Create a JSON file **outside the repository** (or keep it in a password manager and pipe it):

```json
[
  { "email": "student@example.com", "name": "Demo Student", "role": "STUDENT", "password": "<long passphrase>" },
  { "email": "employer@example.com", "name": "Demo Employer", "role": "EMPLOYER", "password": "<long passphrase>" }
]
```

```bash
set -a; source ~/proofwork-demo.env; set +a
npm run seed:demo-accounts -- --i-know --database proofwork < ~/proofwork-demo-accounts.json
```

- Only `STUDENT` and `EMPLOYER` are accepted; an administrator is made only with `admin:create`.
- It adds and never changes: an address that already exists is skipped.
- **Target check.** A production or remote database (any address that isn't this machine, whatever `NODE_ENV` says) is written only with `--i-know` **and** `--database <name>` equal to the database in `MONGODB_URI`. It is checked before connecting and never prints the connection string.
- Passwords must meet the sign-up policy. They are hashed, and never printed.
- Accounts are marked verified without an email, because email delivery is off. Use addresses you control or reserved example domains.
- An employer sees candidates only after their organization is created and approved by an administrator. That is part of the demo content (Phase E), not of this step.

## 6. Environment variables

All set on Render except the first, which belongs to the Vercel build.

| Variable | Where | Value |
|---|---|---|
| `VITE_CODE_EXECUTION` | Vercel build | `disabled` |
| `NODE_ENV` | Render | `production` |
| `FRONTEND_URL`, `APP_BASE_URL` | Render | The Vercel production origin, `https`, no path |
| `MONGODB_URI` | Render | Atlas `mongodb+srv://` string with user and password |
| `REDIS_URL` | Render | Upstash `rediss://` address with password |
| `JWT_ACCESS_SECRET`, `CSRF_SECRET`, `TOKEN_HMAC_SECRET` | Render | Three different random values, 32+ characters |
| `JOB_PAYLOAD_KEY` | Render | 32 random bytes, base64 |
| `COOKIE_SECURE` | Render | `true` (production refuses anything else) |
| `TRUST_PROXY` | Render | `2` expected, unverified (check 2) |
| `EMAIL_DELIVERY`, `EMAIL_TRANSPORT` | Render | `disabled`, `none` |
| `AI_INSIGHTS_ENABLED` | Render | `false` |
| `WORKER_ROLES` | Render | `jobs` (the launcher also forces it) |
| `PORT` | Render sets it | The launcher passes it to the API as `API_PORT` |

Not set: any `SANDBOX_*`, `ANTHROPIC_API_KEY`, an email provider key. The tests in `deploy/config.test.mjs` fill the example in with fake values and confirm that production validation accepts it, and that loosening cookies, TLS or the proxy count is refused.

## 7. Go / no-go checklist

None of these has been run. A box is ticked only by someone who ran it against the real deployment.

| # | Check | How | Result |
|---|---|---|---|
| 1 | **Cookies and CSRF through the Vercel rewrite** | In a browser on the Vercel URL: sign up or in; confirm `pw_at`, `pw_rt`, `pw_csrf` are set for the Vercel host (not `onrender.com`) with `Secure`; reload and stay signed in; make a state-changing request (edit the profile) and confirm it succeeds; sign out and confirm the cookies go. Also confirm a `POST` without `X-CSRF-Token` is refused, and that a large body (a 100 KB bio) and a slow response are not cut off by the rewrite | **NOT TESTED** |
| 2 | **Client IP behind Vercel and Render** | From two networks (laptop, phone), fail sign-in repeatedly: each network must be limited separately (`TRUST_PROXY` too low shares one bucket). Then send a request with a forged `X-Forwarded-For: 203.0.113.9` header: it must not change the bucket (too high lets clients choose their address). Adjust `TRUST_PROXY` by evidence | **NOT TESTED** |
| 3 | **Atlas transactions** | Run the full flow once: sign up, claim a skill, delete the account. These use multi-document transactions; an error mentioning transactions or a replica set means the cluster cannot be used. Also run `npm run db:indexes -- --check` against it | **NOT TESTED** |
| 4 | **Upstash command use over 24 hours** | Read the daily command count in the Upstash console after 24 hours of the service awake. The jobs worker heartbeats every 15 s and BullMQ polls, so an estimate is about 170,000 commands a month for the heartbeat alone against a 500,000 allowance; that is arithmetic, not a measurement. If it trends past the limit, the demo has to sleep more or move Redis | **NOT TESTED** |
| 5 | **Render cold start and recruiter usability** | Leave the service idle 20 minutes, then open the site. Free services sleep after 15 minutes and take about a minute to wake. Record how long the first page and sign-in take and what the browser shows meanwhile. The frontend times requests out at 15 s, so the first request after sleep may fail | **NOT TESTED** |

**Cold start, plainly.** Until check 5 is run, assume the first visit after idle shows an error or a long wait. The practical mitigation is to open `/api/health` a minute before sharing the link. A keep-alive pinger would hide it but keeps the worker, the database and Redis busy all month, which is what checks 4 and the provider rules are about. Choosing between them is a decision for you after check 5.

## 8. Risks and limits

- **Not provider-verified.** Everything above is consistent with the code and with the providers' public pages as read during Phase C. No claim about Vercel, Render, Atlas or Upstash behaviour has been proven.
- **Node 26 on Render** needs the Docker runtime (the image pins it). The image was built and started locally only.
- **Render's free outbound rule.** Render may suspend a free service for unusually high traffic. The worker's constant database and Redis connections are the likely trigger. This is unmeasured.
- **Atlas open to the internet** (section 4.1) is a weaker posture than an allow-list. It is acceptable for a short-lived demo with no real personal data and not for anything else.
- **No email.** Registration of new accounts cannot be completed by a visitor, because a verification link cannot be sent. Visitors use the seeded accounts. Anyone who signs up gets the "email is unavailable" message.
- **Submissions are disabled in the UI** and would stay `QUEUED` if sent to the API directly, as documented in [deployment.md](deployment.md) §5a.
- **Data is public-demo data.** The demo challenges' hidden tests are public in this repository ([execution-security.md](execution-security.md)); nothing private belongs in this deployment.
- **Free tiers change.** Re-read each provider's current limits before relying on them.
