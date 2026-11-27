# ProofWork

ProofWork is a skill verification and talent discovery platform built on evidence. **Don't just claim a skill. Prove it.**

Students solve coding challenges. Their evaluated submissions become skill evidence that can be traced back to its source, and employers find candidates by what they have demonstrated.

> **Status:** Phase 3 is complete: authentication and authorization (registration with email verification, sessions, password reset and change, roles, account deletion). Next is Phase 4, student profiles and skills. See [docs/roadmap.md](docs/roadmap.md).

## Repository layout

| Path                                     | What it is                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [frontend/](frontend/)                   | React 19 + Vite + Tailwind CSS v4 + React Router 7                                                              |
| [backend/](backend/)                     | Express 5 API (modular monolith) + Mongoose                                                                     |
| [worker/](worker/)                       | A separate background worker process. It runs queue jobs (email now; evidence and code execution later)         |
| [packages/shared/](packages/shared/)     | Code used by both the API and the worker: Mongoose models, constants, queue contracts, crypto helpers           |
| [e2e/](e2e/)                             | Playwright end-to-end tests against the real stack                                                              |
| [docs/](docs/)                           | Product, architecture, database, API, security and roadmap documents. Start at [docs/README.md](docs/README.md) |
| [docker-compose.yml](docker-compose.yml) | Local MongoDB 7 (single-node replica set) + Redis 7. **Development only**                                       |

This is an npm workspaces monorepo. Each app declares its own dependencies in its own `package.json`, and there is one `package-lock.json` at the root.

## Prerequisites

| Tool                             | Version                                                         | Install (macOS)                             |
| -------------------------------- | --------------------------------------------------------------- | ------------------------------------------- |
| Node.js                          | 26 (see [.nvmrc](.nvmrc); `npm install` refuses other versions) | https://nodejs.org or a version manager     |
| Docker CLI + Compose, via Colima | Colima ≥ 0.10                                                   | `brew install colima docker docker-compose` |

Docker Compose is installed as a Docker plugin. If `docker compose version` fails, add this to `~/.docker/config.json`:

```json
{ "cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"] }
```

If `docker` can't reach the daemon after `colima start`, select Colima's context with `docker context use colima`.

## First-time setup

```bash
# 1. Start the Docker VM (2 CPUs, 3 GB RAM is plenty for local development)
colima start --cpu 2 --memory 3 --disk 30

# 2. Install all dependencies (all apps) from the repo root
npm install

# 3. Create backend/.env, worker/.env and frontend/.env from the templates, with freshly
#    generated secrets. Existing .env files are never overwritten.
npm run setup:env

# 4. Start MongoDB + Redis, and create the database indexes
npm run infra:up
npm run db:indexes

# 5. Create your administrator account (password is prompted, hidden)
npm run admin:create -- --email you@example.com --name "Your Name"
```

The `.env` files are git-ignored and hold your local secrets. **`JOB_PAYLOAD_KEY` must be identical in `backend/.env` and `worker/.env`**; `setup:env` takes care of that. Every variable is documented in that app's `.env.example`.

## Running the application

Run each app in its own terminal:

| Command                | What it does                                                       | URL                              |
| ---------------------- | ------------------------------------------------------------------ | -------------------------------- |
| `npm run dev:backend`  | API with auto-restart on file changes                              | http://localhost:4000/api/health |
| `npm run dev:worker`   | Worker. **Emails (verification and reset links) are printed here** | — no port, it isn't a server     |
| `npm run dev:frontend` | Vite dev server; forwards `/api` to the API                        | http://localhost:5173            |

Then open http://localhost:5173:

1. Create an account.
2. Copy the verification link from the **worker** terminal into the browser.
3. Sign in.

### Health endpoints

| Endpoint                | Meaning                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /api/health`       | Liveness. Always `200` while the process is up. Reports `ok` or `degraded` plus the MongoDB and Redis state |
| `GET /api/health/ready` | Readiness. `200` only if MongoDB **and** Redis answer a ping, otherwise `503`                               |

## Authentication in brief

Full design: [docs/auth-design.md](docs/auth-design.md).

- **Sign-in sessions use HTTP-only cookies.** The access token lasts 15 minutes. The refresh token lasts 7 days, rotates on every use, and the session ends 30 days after login no matter what. A refresh token reused after rotation revokes the whole session.
- **CSRF:** a signed token (`pw_csrf` cookie + `X-CSRF-Token` header), handled automatically by the frontend's HTTP client.
- **Passwords:** 12–128 characters, no character-class rules, common passwords rejected. Hashed with Argon2id.
- **Registration** never reveals whether an email is already registered. Email links carry their token after `#`, so it never reaches a server.
- **Account deletion** (Account security page) removes the account and its records for real.

## Tests and quality checks

```bash
npm run lint             # ESLint across all apps
npm run format:check     # Prettier (npm run format to fix)
npm test                 # unit tests in every workspace. No Docker needed (in-memory MongoDB)

# Integration tests: real Redis + BullMQ
docker compose --profile test up -d redis-test
npm run test:integration

# End-to-end: a real browser against the real API, worker and frontend
npm run infra:up         # MongoDB + Redis must be running
npm run test:e2e         # uses its own ports (4100/5174), database (proofwork_e2e) and Redis db 1
```

- The first `npm test` downloads a MongoDB 7.0.48 binary (~70 MB) for the in-memory test database.
- The first `npm run test:e2e` needs Playwright's browser: run `npx playwright install chromium` once.

## Local infrastructure

```bash
npm run infra:up       # start MongoDB + Redis (ports bound to 127.0.0.1 only)
npm run infra:status   # show container health
npm run infra:down     # stop and remove the containers (data volumes are kept)
docker compose --profile test down   # also stops redis-test
docker compose down -v               # also deletes the local data volumes
colima stop            # stop the Docker VM when you're done for the day
```

- **MongoDB** runs as a single-node replica set `rs0`, which the auth code needs for transactions. The replica set is initialized automatically by the container's health check on first start.
- **Redis** requires a password (local default `proofwork-local-dev`, overridable with `REDIS_PASSWORD`) and uses `maxmemory-policy noeviction`, which BullMQ requires.

Both are for local development only. Production uses managed services; see [docs/deployment.md](docs/deployment.md).

### Using MongoDB Atlas instead of Docker (optional)

Put your Atlas connection string in `backend/.env` and `worker/.env` as `MONGODB_URI=mongodb+srv://…`. Never commit it. Note that the Atlas free tier (M0) supports transactions.

## Environment variables

Each app has its own documented template: [backend/.env.example](backend/.env.example), [worker/.env.example](worker/.env.example), [frontend/.env.example](frontend/.env.example). The API and the worker validate their environment at startup and refuse to start if anything is missing or malformed. The error names the variable, never its value.

Any frontend variable prefixed with `VITE_` is embedded into the browser bundle, so it must never contain a secret.
