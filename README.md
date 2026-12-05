# ProofWork

ProofWork is a skill verification and talent discovery platform built on evidence. **Don't just claim a skill. Prove it.**

Students solve coding challenges. Their evaluated submissions become skill evidence that can be traced back to its source, and employers find candidates by what they have demonstrated.

> **Status:** Phases 1–14 are complete (Phase 14 added skill guidance with an optional, off-by-default AI explanation, Phase 10 added the student dashboard, Phase 11 the employer discovery pages, Phase 12 organization shortlists, private notes and candidate comparison, Phase 13 administration: users, audit log and an operations snapshot): authentication and authorization; student profiles with a skill taxonomy (claimed skills, visibility, shareable public profiles); organizations (admin review, owner and recruiter roles, email invitations); challenge management (versioned challenges, hidden tests, a student explorer); submissions with a recoverable queue; and sandboxed C++ execution with verdicts. **Code execution is for local development only** and needs a separate set-up (below). Graded results become skill evidence, which students see on their profile and approved employers can search. `npm run evidence:rebuild` recalculates it (needed once for results stored before Phase 9; it only marks students, and the worker calculates). See [docs/roadmap.md](docs/roadmap.md).

## Repository layout

| Path                                     | What it is                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [frontend/](frontend/)                   | React 19 + Vite + Tailwind CSS v4 + React Router 7                                                                  |
| [backend/](backend/)                     | Express 5 API (modular monolith) + Mongoose                                                                         |
| [worker/](worker/)                       | A separate background worker process: email, queue recovery and, with the sandbox, grading and challenge validation |
| [packages/shared/](packages/shared/)     | Code used by both the API and the worker: Mongoose models, constants, queue contracts, crypto helpers               |
| [e2e/](e2e/)                             | Playwright end-to-end tests against the real stack                                                                  |
| [docs/](docs/)                           | Product, architecture, database, API, security and roadmap documents. Start at [docs/README.md](docs/README.md)     |
| [docker-compose.yml](docker-compose.yml) | Local MongoDB 7 (single-node replica set) + Redis 7. **Development only**                                           |
| `content/`                               | Your real challenge files (hidden tests, reference solutions). Git ignores it: back it up yourself                  |

This is an npm workspaces monorepo. Each app declares its own dependencies in its own `package.json`, and there is one `package-lock.json` at the root.

## Prerequisites

| Tool                             | Version                                                         | Install (macOS)                             |
| -------------------------------- | --------------------------------------------------------------- | ------------------------------------------- |
| Node.js                          | 26 (see [.nvmrc](.nvmrc); `npm install` refuses other versions) | https://nodejs.org or a version manager     |
| Docker CLI + Compose, via Colima | Colima ≥ 0.10                                                   | `brew install colima docker docker-compose` |
| Lima (only to run code)          | ≥ 2.3, on an Apple Silicon Mac                                  | `brew install lima`                         |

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

# 4. Start MongoDB + Redis, create the database indexes, load the skill list
npm run infra:up
npm run db:indexes
npm run seed:skills
# Optional: two demo challenges to look at
npm run seed:challenges -- --dir backend/src/scripts/seed/challenges-demo

# 5. Create your administrator account (password is prompted, hidden)
npm run admin:create -- --email you@example.com --name "Your Name"
```

The `.env` files are git-ignored and hold your local secrets. **`JOB_PAYLOAD_KEY` must be identical in `backend/.env` and `worker/.env`**; `setup:env` takes care of that. Every variable is documented in that app's `.env.example`.

### Database commands

| Command                                     | When to run it                                                                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:indexes`                        | First setup, and after pulling changes to the models. In development the API also creates missing indexes when it starts                                       |
| `npm run seed:skills`                       | First setup, and after editing `backend/src/scripts/seed/skills.data.js`. Safe to repeat; never deletes (retire a skill with `status: 'INACTIVE'`)             |
| `npm run seed:challenges -- --dir <folder>` | To load challenge files (see below). Safe to repeat; never deletes                                                                                             |
| `npm run db:reconcile-claims`               | Only if claim counters could be wrong: a database holding student profiles from before the counter existed, or after manual edits. Run it with the API stopped |

**Already set up before Phase 4?** Run `npm install`, `npm run db:indexes`, `npm run seed:skills` and, if you had student profiles, `npm run db:reconcile-claims`.

**Already set up before Phase 5?** Run `npm install` and `npm run db:indexes`, then restart the worker before the API. No data migration is needed.

**Already set up before Phase 6?** Run `npm install` and `npm run db:indexes`, then restart the API and the worker. No data migration is needed.

**Already set up before Phase 7?** Run `npm install` and `npm run db:indexes`, then restart the worker before the API. No data migration is needed ([deployment.md §8](docs/deployment.md#8-submissions-operation-and-recovery-phase-7)).

**Already set up before Phase 8?** Run `npm run db:indexes` and restart the worker before the API. To grade submissions, also set up the sandbox (below).

### Challenge content

```bash
npm run seed:challenges -- --dir backend/src/scripts/seed/challenges-demo   # two demo challenges
npm run seed:challenges -- --dir content/challenges                         # your own content
```

- Run `npm run seed:skills` first. Everything is checked before anything is written; each new challenge is created and published.
- Running it again changes nothing. To publish edited files as a new version, add `--new-version`. Drafts, archived challenges and versions published in the app are never overwritten.
- **Real content lives in `content/`, which Git ignores**, because it holds hidden tests and reference solutions. **Back that folder up yourself.** The committed demo challenges are for trying things out: their hidden tests are public.
- One folder per challenge. The format is described in [contentFiles.js](backend/src/modules/challenges/contentFiles.js).
- **If a load is interrupted**, a draft may be left behind and later runs skip it. In the admin pages, delete the unpublished challenge (or discard the new draft), then load again: see [deployment.md §7](docs/deployment.md#7-challenge-content).

## Running submitted code (optional, local only)

Without this, submissions are saved and stay queued. Student code runs only inside gVisor containers in a separate virtual machine that mounts nothing from your Mac. **This is for local development; it is not safe to offer to the public** ([docs/execution-security.md](docs/execution-security.md)).

```bash
npm run sandbox:up       # create and start the sandbox VM (first run downloads about 0.5 GB)
npm run sandbox:build    # build the image, copy it into the VM, print two settings
# copy the two printed lines into worker/.env (MONGODB_URI must be set there too)
npm run sandbox:verify   # optional: prove the isolation and limits on your machine
npm run dev:worker       # checks the sandbox, validates published challenges, grades
npm run sandbox:down     # stop the VM when you're done
```

After changing `worker/sandbox/Dockerfile` or `runner.c`, run `sandbox:build` again and update `SANDBOX_IMAGE`. Operation and troubleshooting: [deployment.md §9](docs/deployment.md#9-code-execution-setup-and-operation-phase-8-local-only).

## Running the application

Run each app in its own terminal:

| Command                | What it does                                                       | URL                              |
| ---------------------- | ------------------------------------------------------------------ | -------------------------------- |
| `npm run dev:backend`  | API with auto-restart on file changes                              | http://localhost:4000/api/health |
| `npm run dev:worker`   | Worker. **Emails (verification and reset links) are printed here** | — no port, it isn't a server     |
| `npm run dev:frontend` | Vite dev server; forwards `/api` to the API                        | http://localhost:5173            |

Then open http://localhost:5173:

1. Create a student account.
2. Copy the verification link from the **worker** terminal into the browser.
3. Sign in, then open **Profile** to fill in your details, claim skills and, if you like, create a public link.

To try organizations:

1. Create an **employer** account, verify it, and create an organization.
2. Sign in with your administrator account (in a second browser or a private window) and approve it under **Review**. The administrator's tabs also cover users (suspend and reactivate), skills (read only), evidence, operations (a snapshot, not monitoring: it needs a running worker to show one) and the audit log.
3. As the owner, invite a colleague from **Members**, and open the invitation link printed in the worker terminal.

To try challenges:

1. Sign in with your administrator account and open **Challenges** → **New challenge** (or load the demo challenges above).
2. Write the text, add at least one public and one hidden test case, and publish.
3. As a student, open **Challenges**, filter, and read it. Start a new version as the administrator and see that students keep the current one until you publish.
4. As the student, write a solution under **Your solution** and submit it, then open **Submissions**. With the sandbox running you get a verdict; without it, it stays queued.
5. As the administrator, see the challenge's **Validation** section: submissions are graded only once the reference solution has passed.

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

## Student profiles and public links in brief

Full contract: [docs/api-contracts.md](docs/api-contracts.md) §4–§6.

- **Claimed skills are self-reported.** They're always shown as "Claimed"; nothing lets a student mark a skill as demonstrated. Up to 30 per student.
- **Discoverability** is off by default and needs a verified email to turn on. Approved employers can search discoverable students by skill evidence.
- **Public links** look like `/p#<token>`. The token is shown once, only its hash is stored, and replacing or revoking it takes effect immediately. The page sends it to the API in the `X-Profile-Token` header.

## Organizations in brief

Full contract: [docs/api-contracts.md](docs/api-contracts.md) §9 and §12.1; permissions in [docs/auth-design.md](docs/auth-design.md) §8.

- An employer belongs to at most one organization, as an **owner** or a **recruiter**. There is always at least one owner.
- A new organization waits for an administrator to **approve** it (or reject it with a reason, to be edited and sent again). After approval its name and website are locked. An administrator can suspend and reactivate it.
- **Invitations** are emailed, work once, expire after 7 days and only for the invited address. Only a hash of the token is stored.
- Deleting the only member's account deletes the organization; the only owner of an organization with other members must hand over or remove them first.

## Challenges in brief

Full contract: [docs/api-contracts.md](docs/api-contracts.md) §7.1 and §12.2; data model in [docs/database-design.md](docs/database-design.md) §2.10–2.11.

- Only administrators write challenges. **Published versions never change**: to change anything, start a new version and publish it. Archiving is one way.
- **Public test cases** are the examples students see. **Hidden ones**, reference solutions and drafts reach administrators only.
- Challenge text is Markdown; raw HTML shows as text and images aren't loaded.
- A published version is **validated** by running its reference solution in the sandbox with GNU g++. Until it passes, submissions wait; a published version can't be fixed, only replaced by a new one.

## Submissions in brief

Full contract: [docs/api-contracts.md](docs/api-contracts.md) §7.2; lifecycle and recovery in [docs/submission-lifecycle.md](docs/submission-lifecycle.md).

- A verified student submits C++17 source (≤ 64 KB) from a challenge page, for the version they read. Up to 5 a minute and 100 a day.
- With the sandbox, each submission is compiled with GNU g++ 14 (C++17) and run against every test: _Accepted_, _Wrong answer_, _Compilation error_, _Time limit exceeded_, _Runtime error_ or _Memory limit exceeded_. Without it, submissions stay _Queued_.
- For the example tests a student sees each result and their output; hidden tests only as how many passed.
- MongoDB is the source of truth. If Redis loses jobs, the worker rebuilds them; a platform failure never counts against a student, who can retry.
- Only the student sees their source code. Unsubmitted code stays in the browser tab's memory.

## Tests and quality checks

```bash
npm run lint             # ESLint across all apps
npm run format:check     # Prettier (npm run format to fix)
npm test                 # unit tests in every workspace. No Docker needed (in-memory MongoDB)
npm run build -w frontend   # production build

# Integration tests: real Redis + BullMQ
docker compose --profile test up -d redis-test
npm run test:integration

# End-to-end: a real browser against the real API, worker and frontend
npx playwright install chromium   # once
npm run infra:up                  # MongoDB + Redis must be running
npm run test:e2e

# The real sandbox (after sandbox:up and sandbox:build; redis-test running)
npm run test:exec                 # isolation, limits, verdicts, worker end to end
npm run test:e2e:exec             # grading journeys in the browser
```

- The first `npm test` downloads a MongoDB 7.0.48 binary (~70 MB) for the in-memory test database.
- The E2E tests need `backend/.env` and `worker/.env` (from `npm run setup:env`). They use their own ports (4100 and 5174), database (`proofwork_e2e`, dropped and seeded on every run) and Redis database 1, so your development data is untouched and your dev servers can stay running.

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
