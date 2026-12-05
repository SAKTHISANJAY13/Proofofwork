# ProofWork release readiness (Stage 6, 2026-12-05)

**Verdict: not deployable for real users.** It works locally and its tests pass locally. Production can't send email, has no operational backups, no deletion ledger, no monitoring and no hosting, and none of the current code is committed or has run in CI. Public code execution is **not** safe or approved.

## 1. Repository state

`main` is at `8939ebe`. Everything since (Phase 14 and later, CI included) was uncommitted when this audit was made. It is now on the branch `feature/stage-6-release-readiness`, not merged. Finding C1 below describes the state at audit time.

## 2. Audit findings

"Local" means it can be done safely on a laptop. "Decision" means it needs your approval first.

### Critical (blocks real users)

| # | Finding | Evidence | Impact | Recommendation | Decision | Paid |
|---|---|---|---|---|---|---|
| C1 | All recent work is uncommitted | `git status` | One disk failure loses it; CI can't run | Review, commit on a branch, push, open a PR | Yes (your instruction) | No |
| C2 | No production email transport | Only `console` exists, refused in production | Nobody can verify an address, reset a password or accept an invitation. (The jobs worker now runs without it: deployment §5a) | §6 | Yes: provider | Free tier possible |
| C3 | No operational backups | backup-recovery.md | Data loss is permanent | Schedule the tool of §5, copy off site, alert | Yes: where | Yes |
| C4 | No deletion ledger | backup-recovery.md §5 | A restore brings deleted people's data back | Approve the design, then build | Yes | Small |
| C5 | Execution sandbox not assessed | execution-security §8, every box open | Escape or abuse risk with strangers' code | Launch **without** execution | Yes | Yes |

Without C5 a launch is possible but submissions stay queued, so no one gains evidence: the product's main promise is not delivered.

### High

| # | Finding | Evidence | Impact | Recommendation | Decision | Paid |
|---|---|---|---|---|---|---|
| H1 | Nothing alerts | deployment §5a | Outages and failed backups go unseen | §11 | Yes: service | Maybe |
| H2 | An email request exists only in Redis | `lib/emailQueue.js`; backup-recovery §6 | Redis loss or 5 failures silently lose emails | Outbox, §6 | Yes: stores token material | No |
| H3 | No production artifacts or host | No Dockerfile for API, worker or frontend; compose is local only | Nothing to deploy | Choose §3, then write them | Yes | Yes |
| H4 | Documented domain layout would break sign-in | deployment §3 shows `app.`/`api.`; §4 step 6 says the CSRF cookie needs one origin | Every unsafe request fails | One origin behind a reverse proxy | Yes | No |
| H5 | CI has never run | `.github/` untracked | Unknown whether it passes there | C1 first | — | No |
| H6 | Note privacy undecided (D2–D7, F5) | open-decisions | An erasure or access request can't be handled | §8 | Yes | No |
| H7 | No penetration test | — | Unknown vulnerabilities | Commission before public launch | Yes | Yes |
| H8 | Missing rate limits (RL1–RL3) | `middleware/rateLimit.js`, routes | Cheap database load and abuse | §9 | Yes | No |

### Medium

| # | Finding | Recommendation | Status |
|---|---|---|---|
| M1 | Production started without indexes (F12) | Refuse to run | **Fixed** |
| M2 | A crash after startup exited 0, so a supervisor saw a clean stop | Exit 1 | **Fixed** |
| M3 | A failing evidence rebuild still reported healthy | Report the turn as unsuccessful | **Fixed** |
| M4 | No backup, verify, restore or retention tooling | Build and rehearse | **Fixed locally** (not operational) |
| M5 | A restore revived sessions, tokens, invitations and public links | Withdraw them all before serving | **Fixed** (`db:quarantine-restore`) |
| M6 | A rebuild can't be cancelled with no jobs worker (F11) | It resumes when the worker starts; the operations page says when none has the role. A cancel command is optional | Open, decision |
| M7 | An email job that stalls twice is dropped and not counted | Covered by the outbox | Open |
| M8 | Frontend security headers are only tested locally; HSTS and HTTPS not at all | Verify on the real host | Open |
| M9 | Real Anthropic call never made | §12 | Open |
| M10 | Account deletion of a very large history not measured (60 s transaction limit) | Measure with realistic data | Open |

### Low

| # | Finding | Recommendation |
|---|---|---|
| L1 | MongoDB pool size and HTTP server timeouts are library defaults | Set after choosing the host; a proxy should also limit slow requests |
| L2 | `/api/health` publicly reports dependency states and uptime | Expose only `/ready` through the proxy, or accept |
| L3 | If MongoDB is down at start, requests in the moment between connecting and the index check are not held back | Accept; readiness is the gate |
| L4 | No image vulnerability scan | Add when images exist |

### What was found to be in place

Environment validation that refuses insecure production values (https origin, Secure cookies, proxy count, MongoDB and Redis credentials and TLS, distinct secrets); HTTP-only cookies with session-bound CSRF; refresh rotation with reuse detection; session revocation on suspension, reset and password change; helmet on the API; fail-closed limits on sensitive actions; graceful shutdown; leases and conditional writes for submissions; evaluation jobs rebuilt from MongoDB; resumable, idempotent evidence rebuild; a worker heartbeat with per-capability state. These rest on code reading and the local test suite, not on an external review.

## 3. Deployment architecture

### Recommended (web application only, no code execution)

```text
Browser ──HTTPS──► one origin, app.<domain>
                    │
            ┌───────▼──────────────── application VM ───────────────┐
            │ reverse proxy (TLS, security headers, body limits)    │
            │   /      → built frontend files                       │
            │   /api/* → API process (loopback)                     │
            │ jobs worker (separate process)                        │
            │ Redis (loopback only, password, noeviction, AOF)      │
            └───────┬────────────────────────────┬──────────────────┘
                    │ TLS, IP allow-list          │ HTTPS
              MongoDB Atlas M10            email provider
              (provider backups)
              + our encrypted dumps ──► object storage (other account)

  Not deployed: execution VM (own host, outbound to MongoDB and Redis only)
```

One origin keeps cookies and CSRF working unchanged (H4). Redis on loopback satisfies the production checks without TLS; a Redis in a neighbouring container counts as remote and needs TLS. Before an execution host exists, Redis must be reachable from it over TLS, which revisits this choice.

### Lower-cost alternative

The same VM (2 GB), MongoDB Atlas Flex, and Resend's free plan. Trade-offs: shared database hardware, weaker backup guarantees (confirm what Flex offers; its pricing page did not show it), and 100 emails a day, which a registration burst can exhaust. Not recommended: a sleeping free-tier container (the worker's loops stop), Atlas M0 (no backups), or a self-hosted single-node database on the same VM without tested off-site restores.

### Comparison

| Concern | Recommended | Lower cost |
|---|---|---|
| Network isolation | Redis private; database by allow-list | Same |
| Operations | You patch one VM; database managed | Same, tighter memory |
| Backups | Provider's plus ours | Mostly ours |
| Scaling | Larger VM, then split API and worker, then managed Redis | Upgrade tiers |
| Single point of failure | The VM | The VM |

**Your responsibilities either way:** OS patches, TLS renewal, secret storage and rotation, index step on each release, backup alerts and restore drills, log retention (30 days), incident response.

## 4. Monthly cost

Verified on official pages on 2026-12-05. Pages show "$" without naming a currency. Taxes excluded.

| Item | Price shown |
|---|---|
| DigitalOcean Basic Droplet | 2 GiB/1 vCPU $12; 4 GiB/2 vCPU $24; 8 GiB/4 vCPU $48 |
| MongoDB Atlas | M10 $0.08/hour; Flex $8–30; M0 free, no backups |
| Resend | Free 3,000/month, 100/day; Pro $20 for 50,000 |
| Postmark | Free 100/month; Basic from $15 for 10,000 |
| Amazon SES | $0.10 per 1,000 à la carte; Essentials $0.16 per 1,000 |
| Upstash Redis (if Redis is managed) | Fixed 250 MB $10; $0.20 per 100,000 commands |
| Hetzner Cloud | Only "from €5.49–36.99" by category, some shown unavailable |

| Estimate | VM | Database | Email | Total before extras |
|---|---|---|---|---|
| Recommended | $24 | ≈ $58 (M10 × 730 h) | $0–20 | **≈ $82–102** |
| Lower cost | $12 | $8–30 | $0 | **≈ $20–42** |

Assumptions: one region, one environment, under 3,000 emails a month on the free plan, light traffic. **Not included or verified:** domain, backup storage, Atlas backup storage charges, uptime monitoring, data transfer overage, a staging environment, AI usage, an execution host (an 8 GiB droplet would add about $48, and its suitability for gVisor is untested), assessments. No account was created.

## 5. Backup, restore and deletion protection

Built and rehearsed locally: `npm run backup -- create | check | verify | restore`, retention pruning, fixed-code failure reporting, and `db:quarantine-restore`. Details, the exact test and its limits: [backup-recovery.md](backup-recovery.md) §3–4. The deletion ledger's design and threat analysis are in §5 there. **Not built; needs approval.**

## 6. Email (design only; nothing sent)

**Outbox.** An `emailOutbox` collection written in the same transaction as the change that causes the email: `{template, userId | inviteId, orgId?, sealedToken?, state, attempts, nextAttemptAt, expiresAt, providerMessageId?}`. No address, no plaintext token. The jobs worker claims due rows with a lease, as submissions do; BullMQ only wakes it, so Redis loss loses nothing.

- **At least once.** The row's id is the provider idempotency key. A crash after acceptance can still send twice if the provider ignores it.
- **Expiry.** Rows expire with their token; each attempt rechecks it, as today. A TTL index removes them.
- **Deletion.** A new `ACCOUNT_DELETION_STEPS` entry.
- **Delivery status.** A signed webhook records delivered, bounced or complained against the message id. Hard bounces and complaints stop further mail to that account.
- **Metrics.** Counts only; provider errors reduced to fixed codes.
- **Change it brings.** Sealed tokens would now be at rest in MongoDB and its backups; they are useless without `JOB_PAYLOAD_KEY`. This is why it needs approval.

There is **no email-change feature**, so no such email exists. Templates today: verify, account exists, reset, password changed, organization approved, rejected, invitation.

**Provider.** Recommended: Resend to start (free tier covers early use; simple API). SES is cheapest at volume but needs AWS setup and sandbox removal. Postmark is a sound paid choice. Their idempotency and webhook features were **not verified** here. Any of them needs a domain with SPF, DKIM and DMARC.

## 7. Security review

Code reading plus the local suite; **not** a penetration test.

- **Authentication:** no new weakness found. Open: RL1, RL2. No multi-factor authentication, including for administrators (consider before real users).
- **Authorization:** every route is expected in the authorization matrix; organization routes also in the organization matrix; non-members get 404; discoverability is checked live. No change made.
- **Public profile:** token in a header, hashed at rest, 60/min/IP, same 404 for every failure.
- **Infrastructure:** production checks as above. HSTS, real TLS and proxy behaviour untested (M8). Secrets live in `.env` files locally; no secret store chosen.
- **Dependencies:** see §15 for the audit result.

## 8. Note privacy: D2–D7 and F5 (undecided; nothing implemented)

**F5** is the D3 consequence: text about an unavailable candidate stays stored and can't be read or deleted in the app, so an erasure request can't be handled there. A legal check for your users' locations has not been done and should precede D3–D7.

| ID | Today | Privacy / security | Recommended | Affects | Retention / migration |
|---|---|---|---|---|---|
| D2 | A suspended owner counts as an owner | An organization may have no active owner; that person can't delete their account (erasure) | Count only active owners; operator deletion | `lib/policies.js`, deletion step, members UI | No migration; find ownerless organizations first |
| D3 / F5 | Owners can't delete notes about unavailable candidates | Erasure can't be met | Owners may delete only, without seeing text or candidate | `notes.service`, one new route, shortlist UI, both matrices | None |
| D4 | Notes kept indefinitely | Accumulation, also for suspended organizations | A fixed period; you choose it (12 months after removal is a starting proposal) | A sweep or TTL field, UI notice | Backfill a date on existing rows; deletion is irreversible |
| D5 | Students see or erase notes only by deleting their account | Access requests unanswered | A verified operator process with a response time; decide whether authors' names are withheld | Runbook, later an operator script | None |
| D6 | Note actions not audited | No accountability | Audit ids only, never text | Audit actions, `AUDIT_DETAILS`, admin page | From then on only; follows audit retention |
| D7 | Students not told | Can't know to ask | Say so beside the discoverability setting, plus a privacy notice | Student profile UI | None |

## 9. Rate limits

Nothing changed: each number is your decision. All new limits would use the existing `rateLimit.js` limiter, with authorization-matrix and `429` tests.

| ID | Missing | Threat | Proposed | False-positive risk |
|---|---|---|---|---|
| RL1 | `verify-email`, `reset-password`, `refresh`, `logout`, `csrf` | Database load; guessing is impractical (256-bit) | Per IP, allow if Redis is down: 30/15 min for the two token routes, 300/min for the others | Campuses share an IP; keep the high ones high |
| RL2 | No per-account sign-in limit | Distributed password guessing | 20 failures an hour per account that adds delay or a challenge rather than locking | A hard lock would let anyone lock the owner out |
| RL3 | General limit (auth-design §9): profile, claims, public link, organization and members, skill search, insight delete, admin review and challenge writes | Spam writes; 5 MB bodies on admin challenges | 120 writes/min per user; skill search 300/min per user; admin writes use the existing `adminWriteUser` | Low; skill search while typing is the one to watch |
| RL4 | Candidate reads allow when Redis is down | Unlimited reads by an approved employer during an outage | Keep, and alert on Redis outages | — |

## 10. Worker reliability

- **Delivery is at least once.** Idempotency holds for submissions and verdicts (claims, lease token, one transaction), evidence (recalculated whole) and validation. It does **not** hold for email beyond a provider honouring the idempotency key.
- **Fixed here:** M1, M2, M3. M3 changes an expectation an existing test asserted: a turn whose rebuild step fails no longer counts as success, so the `evidence` capability shows `failing` after about 5 minutes even though other students are still recalculated.
- **Visible permanent failures:** `INTERNAL_ERROR` submissions, evidence `failing` count, email `failed` count. Gaps: M7, and none of them alerts.
- **Open:** F11 (M6); run exactly one execution worker (P8-9).

## 11. Monitoring (design; no provider chosen)

Liveness is `/api/health` (the process answers). Readiness is `/api/health/ready` (MongoDB and Redis answer). Operational figures stay behind the admin operations endpoint and logs; nothing new goes public.

| Signal | Source | Starting threshold | First action |
|---|---|---|---|
| API down | External check of `/api/health/ready` | 3 failures in 3 min | Check the process, then MongoDB and Redis |
| Error rate, latency | Proxy logs | 5xx > 2 % or p95 > 1 s for 10 min | Logs by `requestId` |
| Worker missing or `failing` | Heartbeat | 5 min | Restart; read its last errors |
| Submission queue wait | Oldest queued | > 2 min with execution on | Sandbox health |
| `INTERNAL_ERROR` rate | Submissions | > 5 % in 15 min | Stop the execution worker |
| Expired leases, stalled jobs | Operations, logs | Any for 10 min | deployment §8 |
| Email failures | `emailStats` | > 5 % in an hour | Provider status |
| Evidence or rebuild failing | Operations | Any for 15 min | Logs; evidence-rules |
| MongoDB, Redis | Provider metrics | Down; memory or storage > 80 % | Scale or clean |
| Backup | `backup create` exit, and `check` daily | Any non-zero | backup-recovery §3 |

The heartbeat and operations data need an alerting reader: a small internal script run by the scheduler, to be built once a destination (email, chat) is chosen. Runbooks that exist: deployment §8–9 and backup-recovery §4. Missing: credential rotation, incident response, rollback rehearsal.

## 12. AI acceptance test (you run it; not run)

AI is off by default. In tests the provider is faked. The input is an allow-list (`modelInput.js`), output is accepted whole or rejected (`modelOutput.js`), limits are 3/hour and 6/day per student and `AI_DAILY_CALL_LIMIT` for the platform, and the module writes only analyses and usage counts.

1. In the Anthropic Console, create a workspace with a low monthly spend limit (for example $5) and a key in it. Never paste the key into chat.
2. In your own editor set in `backend/.env`: `AI_INSIGHTS_ENABLED=true`, `ANTHROPIC_API_KEY=…`, `AI_DAILY_CALL_LIMIT=1`. Check `env | grep ANTHROPIC_CUSTOM_HEADERS` prints nothing.
3. Start the app locally with a **dummy** student who has at least one graded result.
4. Open Skill guidance, accept consent, generate **once**. The SDK may retry once on a transient error, so at most two requests.
5. Expect: an answer within about 30 s; summary up to 600 characters, notes and up to 5 recommendations, each naming only skills and challenges shown on the page; no links, markup or percentages.
6. Record: latency, input and output tokens (API log and `aiusages`), the Console's cost, and whether any sentence claims something the facts beside it don't support.
7. A `502 AI_INVALID_RESPONSE` means validation refused it: note it, don't retry in a loop.
8. Clean up: withdraw consent in the app, restore `AI_INSIGHTS_ENABLED=false`, delete the key in the Console.

Expected size (an estimate, not measured): about 4,000 input and 1,500 output tokens, well under one US cent on the default model at the prices recorded in Phase 14; check current prices first. One good answer shows the integration works, not that guidance is reliably accurate.

## 13. Sandbox

**In place (local):** a Lima VM with no host folders and no outbound connections after set-up; gVisor; container with no network, no capabilities, `no-new-privileges`, read-only root, non-root user, memory without swap, one CPU, PID limit, no log files. `sandbox:verify` checks these on this machine.

| Threat | Control | What remains |
|---|---|---|
| Escape to VM or host | gVisor inside a VM | Kernel, runtime or hypervisor bugs |
| Denial of service | CPU, memory, PID, time and output limits | One worker, one container: a stream of slow programs delays everyone; no per-student fairness |
| Cross-submission | Fresh containers | Shared VM and kernel; timing side channels |
| Compiler attacks | Compile inside the sandbox with limits | Compiler bugs |
| Data leakage | No network; hidden-test output never shown | Pass counts can still be probed over many attempts |
| The worker itself | Only `sandbox/` talks to Docker | The worker holds database access and the Docker socket (root in the VM) |
| VM lifecycle | Pinned packages and image | No automatic updates; patching means rebuilding |

**Required before exposure:** every item of execution-security §8, on a dedicated Linux host, plus an independent assessment. **Safe next test, local only:** rebuild the VM from newer pins, run `sandbox:verify`, scan the image. No breakout testing on your laptop. Passing tests do not make it secure.

## 14. CI/CD

The workflow (not yet pushed): Ubuntu 22.04, actions pinned by commit, Node from `.nvmrc`, `npm ci`, a Redis container, `npm run ci` (lint, format, unit, script tests, integration, build, `npm audit`), and a separate end-to-end job. No secrets, no deploy. Sandbox checks need the VM and run only locally. **It has never run on GitHub.**

Proposed release flow: pull request (both jobs required) → merge to `main` (same checks) → build once → back up → `npm run db:indexes` → deploy API, then jobs worker, then frontend (the order for this release; deployment §4 step 5) → check readiness, a sign-in and the operations page → on failure redeploy the previous build in reverse order (deployment §2a; no `--drop-stale`). Deployment stays manual until a host exists.

## 15. Tests executed in this stage

Run on one Mac on 2026-12-05, before the worker-independence change. The pull request describes the later run. This section was left unfilled in the first version of this report by mistake.

| Check | Result |
|---|---|
| Lint, format, frontend build, `git diff --check` | Passed |
| Unit: shared / frontend / backend / worker | 130 / 610 / 2061 / 364 |
| Backup tool | 5 |
| Integration: backend / worker | 25 / 41 |
| End-to-end / with the real sandbox | 51 / 16 |
| `sandbox:verify` / `test:exec` | 96 / 96 |
| `npm audit` | 0 vulnerabilities |
| Backup, restore, quarantine on disposable servers | By hand, passed |

**Not run:** any hosted environment, HTTPS, real email, a real AI call, load tests, penetration test.

## 16. Files changed in this stage

- Fixes: `backend/src/config/db.js` and test, `backend/src/server.js`, `worker/src/{index,lifecycle}.js`, `worker/src/lifecycle.test.js`, `worker/src/evidence/index.js` and test, `packages/shared/src/models/indexes.js` (new), `packages/shared/package.json`
- Recovery: `scripts/backup/` (new), `backend/src/scripts/restore/` and `quarantineRestore.js` (new), `scripts/ci.mjs`, `package.json`, `backend/package.json`
- Documents: this file (new), `backup-recovery.md`, `deployment.md`, `open-decisions.md`, `CLAUDE.md` (commands only)

No dependency added.

## 17. Checklist

| Item | Class |
|---|---|
| CI checks (local) | Implemented and tested |
| GitHub Actions | Implemented but not externally verified; needs your commit and push |
| Deployment | Requires my approval; requires paid infrastructure |
| HTTPS, headers | Blocked on deployment |
| Production email | Requires my approval |
| Backups | Tool implemented and tested; operation requires paid infrastructure |
| Restore verification | Rehearsed locally; not externally verified |
| Deletion ledger | Requires my approval (designed only) |
| Privacy decisions | Requires my approval |
| Rate limits | Existing ones tested; RL1–RL3 require my approval |
| Monitoring and alerts | Blocked (no destination) |
| Worker recovery | Implemented and tested locally |
| AI acceptance | Requires my approval (you run it) |
| Penetration test | Requires independent assessment |
| Sandbox assessment | Requires independent assessment |
| Security review | Internal only |
| Runbooks | Partly written, not rehearsed |
| Rollback | Documented, not rehearsed |

## 18. Decisions needed from you

1. Commit and push (branch and PR) so CI can run?
2. Launch scope: web application without code execution, or wait for an assessed execution host?
3. Hosting: the recommended or lower-cost design, and a domain.
4. One-origin layout (replaces the `app.`/`api.` plan).
5. Email provider, and the outbox with sealed tokens at rest.
6. Deletion ledger: store, replaying a recorded-but-failed deletion, behaviour when it can't be written.
7. Backup destination, recovery targets and retention.
8. D2, D3, D4 (period), D5, D6, D7; commission a legal check.
9. RL1–RL4 numbers.
10. F11: add a cancel command or leave as is.
11. Alert destination and monitoring service.
12. Whether to run the AI acceptance test, or launch with AI off.
13. Penetration test and sandbox assessment: who and when.

## 19–21. Answers

- **Deployable?** No. Without C2 new people can't verify an address; C3, C4 and H3 follow.
- **Can real users safely use it?** No.
- **Is public code execution safe?** No. It is refused in production and must stay so.

## 22. Release sequence

1. Review the pull request; get CI green.
2. Decide scope, hosting, domain, email.
3. Build the outbox and transport, deployment files, proxy headers; approved rate limits and privacy changes.
4. Build the deletion ledger; set up backups and alerts.
5. Staging on real infrastructure: HTTPS, headers, email delivery and bounces, a full restore drill, rollback rehearsal, load and large-account deletion.
6. Penetration test; fix; privacy notice and terms.
7. Limited launch with execution off and AI off.
8. Separately: execution host, assessment, approval to remove the production refusal.
