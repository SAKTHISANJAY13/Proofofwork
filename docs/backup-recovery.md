# Backup, restore and recovery

> **No backup is operational.** There is no production database, no scheduled backup, no off-site copy and no alert. A backup tool exists (§3) and has been rehearsed locally on dummy data. The deletion ledger (§5) is designed but not built.

## 1. What has to be recoverable

| Data | Where | If lost |
|---|---|---|
| Everything of record: accounts, claims, challenges, submissions, evaluations, organizations, notes, audit log | MongoDB | Gone for good without a backup. **Back this up** |
| Evidence (`skillevidences`, `evidencestates`) | MongoDB | Recalculable from evaluations (`npm run evidence:rebuild`) |
| Queued jobs, rate-limit and email-cap counters, worker heartbeats | Redis | Mostly rebuilt or expendable (§6). Not backed up |
| Real challenge files | `content/` (outside Git) | Back up separately, encrypted (deployment §7) |
| `JWT_ACCESS_SECRET`, `CSRF_SECRET`, `TOKEN_HMAC_SECRET`, `JOB_PAYLOAD_KEY` | Platform secret store | Keep a copy in a password manager, **never beside the database backups**. Replacing them signs people out and strands queued email links |
| Sandbox image | Rebuilt from the repository | Published versions are validated again |

## 2. Proposed strategy (needs approval)

| Item | Proposal |
|---|---|
| Production | A MongoDB tier with continuous backup and point-in-time restore (for Atlas, a paid dedicated tier; **M0 has no backups**, so check the chosen tier's current offer before relying on it) |
| Self-hosted alternative | `mongodump --oplog --gzip` of the whole replica set, at least daily, encrypted, copied off the host |
| Retention | At most 30 days (deployment §6) |
| Recovery point / time (proposed targets, unmeasured) | Lose at most 24 hours with daily dumps, minutes with point-in-time restore; restore within 4 hours |
| Access | A backup holds everything the database holds, source code, hidden tests and private notes included. Encrypt it and give access to fewer people than the database |
| Drill | Restore into an isolated database before launch, then quarterly, and after a major MongoDB upgrade |

Needed from outside this repository: the database service or host, off-site storage, an encryption key kept apart from the backups, a scheduler, and an alert when a backup fails or is missing.

## 3. The backup tool

`npm run backup -- <command>` (`scripts/backup/`) wraps `mongodump` and `mongorestore`, which must be installed (MongoDB Database Tools). It reads its settings from the environment only, never a `.env` file.

| Command | Does | Needs |
|---|---|---|
| `create` | Dumps with `--oplog`, encrypts (AES-256-GCM) as it writes, writes a manifest with a SHA-256, checks the result opens, then prunes | `BACKUP_ENCRYPTION_KEY`, `BACKUP_DIR`, `BACKUP_MONGODB_URI` |
| `check` | Fails unless the newest backup is recent (`BACKUP_MAX_AGE_HOURS`, 26) and intact | key, `BACKUP_DIR` |
| `verify <file>` | Checksum and full decryption | key |
| `restore <file>` | Authenticates the whole file, refuses a server that holds any collection, then restores with oplog replay (indexes included) | key, `BACKUP_RESTORE_URI` |

- Each run prints one line of JSON with a fixed code. Anything but exit 0 is a failure. The tool's own output is discarded, because it can quote the connection string; to diagnose, run the MongoDB tool by hand.
- The connection string reaches the tool in a temporary file readable only by its user, not on the command line.
- `BACKUP_RETENTION_DAYS` is 1–30 (default 30, the promise in deployment §6). The newest backup is never pruned, so if backups stop, one older than the retention remains until `check`'s failure is acted on.
- `--oplog` covers the whole server, so the URI must not name a database, and the user needs the `backup` role (`restore` to restore). `BACKUP_OPLOG=false` is for a server without an oplog.
- **Not provided:** a scheduler, off-site copy, immutable storage, alert delivery, key storage. Keep the key apart from the backups: without it they are unreadable.

**Known limitations, not yet fixed.** Fix these before relying on the tool or monitoring it.

- A `BACKUP_MAX_AGE_HOURS` that isn't a plain number (for example `26h`) makes `check` accept a backup of any age. Leave it unset or give a number.
- `restore` ignores a failure of its second decryption: if the file changes after verification and `mongorestore` still exits 0, success is reported.
- A killed `create` can leave a `.partial` file, which pruning never removes.

**Tested (2026-12-05).** `npm run test:scripts` (stand-in tools: encryption, tampering, wrong key, failed dump, pruning, staleness). By hand, with MongoDB 7.0 and tools 100.20.1 in two disposable containers, 500 dummy accounts: `create`, `check`, `restore`; the restore had the same 25 collections, 94 indexes and `dbHash`; a second restore was refused (`TARGET_NOT_EMPTY`); the quarantine step (§4) ran on it.

**Not tested:** a dump while the application writes, realistic size or duration, authentication and TLS, a managed service's restore, point-in-time recovery, off-site copy, scheduling, and the application serving from a restored database.

## 4. Restore runbook (steps 2 and 6 rehearsed; the whole is not)

1. Stop the API and both workers. Nothing serves the restored data until step 9.
2. Restore into a **new, empty** server (`npm run backup -- restore <file>`). Keep the damaged one untouched.
3. Point at a **new, empty Redis** (jobs and counters belong to the old state).
4. `npm run db:indexes -- --check`, then `npm run db:indexes` if anything is missing.
5. Re-apply account deletions made after the backup (§5). **The ledger this needs is not built. Until it is, a restored database must not serve real users.**
6. `RESTORE_MONGODB_URI=… npm run db:quarantine-restore -- --confirm <database name>`. It removes sessions, refresh tokens, email tokens and stored AI analyses (with their consent), revokes pending invitations, removes every public link and turns discoverability off. Safe to repeat. Passwords are not changed.
7. Repeat suspensions, member removals and archivals made after the backup (§5).
8. `npm run evidence:rebuild`.
9. Start the jobs worker, then the API. Check `/api/health/ready`, the admin operations page and a sign-in. Submissions that were `QUEUED` or running are picked up again by the recovery sweep, with their claim counts.

## 5. What a restore undoes

A restore returns the database to an earlier moment. Everything decided since then is lost, including decisions that protect people:

| Done after the backup | After restoring | Needed |
|---|---|---|
| Account deleted | The account, source code and notes about the person are back | Deletion ledger |
| Password changed or reset; sessions revoked | The old password and sessions work again | Quarantine ends sessions; the old password needs the ledger |
| Account or organization suspended; member removed; invitation revoked | Reversed | An administrator repeats them from a record kept outside the database |
| Public profile link revoked or replaced | The old link works again | Quarantine removes every link |
| AI consent withdrawn; note deleted; skill claim removed | Back | The withdrawal belongs in the ledger too |
| Challenge archived or published | Reversed | Repeat by hand |
| Expired sessions, tokens, invitations, analyses | Removed again by the TTL indexes | Nothing |

### Account deletion

Deletion itself is consistent: sessions are revoked first, then everything is removed in one transaction (database-design §4), so a failure leaves a signed-out but complete account, and the person can try again. Queued jobs for a deleted account are discarded when they run. Two limits:

- That transaction has not been measured on an account with a very large history. MongoDB aborts a transaction after 60 seconds by default.
- The **deletion ledger** promised in deployment §6 does not exist. Its audit entry holds no user id on purpose, so it can't stand in.

### Deletion ledger: proposed design (needs approval; not built)

| Threat | Handling |
|---|---|
| A restore brings back a deleted account | Replay the ledger before serving |
| The old database and the ledger are restored together | The ledger lives outside the database and its backups, append-only |
| A deletion commits but is never recorded (crash) | Record the intent **before** the deletion transaction. If it then fails, replay deletes an account whose owner asked for deletion; the person was told it failed, so this must be accepted knowingly |
| The ledger itself leaks | It holds only `HMAC(ledger key, user id)`, event type and time. Without the key and the database it names no one. It is still personal data |
| An entry is forged to delete an account | Write access for the API only, no overwrite or delete; a per-entry MAC |
| Replay runs twice, or two restores happen | Replay is idempotent: it hashes each restored user id and deletes matches through `ACCOUNT_DELETION_STEPS` |
| Several API instances | Each entry is its own object with a unique name; nothing is read-modified-written |

| Option | Verdict |
|---|---|
| External append-only object store with object lock, one object per event | **Recommended.** Survives database loss. Costs a bucket (price not checked) |
| Tombstones or an account-generation id inside MongoDB | Rejected: restored away with everything else |
| A second MongoDB or Redis | Survives some failures, but not an operator's mistake or the same provider account |
| Quarantine plus forced password reset for everyone, no ledger | Closes credential reuse, but **deleted people's data still returns**. Not enough |

Events: `ACCOUNT_DELETED`, `PASSWORD_CHANGED` (replay: clear the restored password, forcing a reset), `ACCOUNT_SUSPENDED` and `REACTIVATED` (latest wins), `AI_CONSENT_WITHDRAWN` (quarantine already covers it). Sessions, tokens and public links need no events, because quarantine removes them all. Retention equals the backup retention plus a margin. The ledger key is a new secret kept with the others; rotating it means keeping old keys until their entries expire.

Decisions needed: where it lives and its cost; whether a recorded but failed deletion may be replayed; what happens to deletion when the ledger can't be written (recommended: refuse with "try again").

## 6. Redis: outages, restarts and loss

MongoDB is the truth; Redis wakes workers up and counts requests.

| While Redis is down | Behaviour |
|---|---|
| Sign-in, registration, password and verification email requests, creating organizations, invitations, submitting, shortlist and admin writes, AI generation, other sensitive actions | `503`: the limit can't be checked, so the request is refused |
| Public profile, reading challenges, submissions, evidence, candidates and AI guidance | Served without the limit |
| A registration or resend whose email can't be queued | `503`. A new account may already exist; signing in and resending works |
| An invitation | `503`, and the invitation is revoked |
| Password-reset, password-changed and organization status emails | Dropped, with a log line |
| Evidence updates | Unaffected (driven by MongoDB) |
| Admin operations page | Shows workers and queues as unknown, never zero |

| After | What happens |
|---|---|
| A restart with persistence | Jobs and counters survive. With `appendfsync everysec`, a crash of the machine can lose about the last second |
| Redis wiped or replaced | Evaluation jobs are re-created from MongoDB by the recovery sweep; validation jobs by the execution role's sweep. **Queued emails are lost** and not re-created: people request a new link, owners invite again, approval notices are not repeated. Rate limits and email caps start from zero |
| Memory full (`noeviction`) | Writes fail, so the refusals above apply. Nothing is silently evicted |
| An email failing 5 times | The job is removed; the failure is counted by day and template (`emailstats`) and logged without the address. It is not sent again |
| A worker dies holding a job | Its lock expires and BullMQ gives the job to a worker once more. A job that stalls twice is dropped, with a log line but no count |
| A worker is stopped | It finishes the email in hand (10 s at most) and releases evaluation claims |

Submissions, evaluations, validation and evidence are driven by MongoDB, so a lost or duplicated job changes nothing: claims and leases decide. **Email is the exception**: the request to send one exists only in Redis. A durable outbox in MongoDB would close that gap; it is not built, and it would store token material, so it needs a design and approval.

Tested by the integration suite (`npm run test:integration`): limits failing closed, queue recovery after a dropped connection, email retries and a job taken over from a dead worker, and rebuilding the evaluation queue after Redis loses everything. Rehearsed on 2026-12-05 in a throwaway Redis 7 with the local settings: a key and a list survived a restart, and a key written 2 seconds before the process was killed survived. A host or power failure was not tested.

## 7. Open decisions

1. Hosting for MongoDB and Redis, and what it costs.
2. The recovery targets and retention in §2.
3. Approval of the deletion ledger design (§5). It blocks serving real users from a restored database.
4. Where a record of suspensions and other protective actions lives, for replaying after a restore.
