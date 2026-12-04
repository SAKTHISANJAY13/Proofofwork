# Decision Log & Open Decisions

## Approved (2026-11-27)

### Evidence
| ID | Decision |
|---|---|
| E1 | ASSESSED ≥ 1 unique attempted · PARTIALLY_DEMONSTRATED ≥ 1 unique passed · DEMONSTRATED ≥ 3 unique passed incl. ≥ 1 Medium/Hard. Pass = ACCEPTED. Pass rate = unique passed / unique attempted |
| E2 | Claim and evidence are separate; evidence is shown even when the skill isn't claimed |
| E3 | Language skill (C++) comes from the submission language |
| E4 | Partial test passes don't count toward status; score is informational |
| E5 | Recency is displayed (stale after 12 months); no decay in v1 |
| E6 | Tags are snapshotted at submit time; retroactive re-tag is an explicit admin action |
| E7 | Archived challenges keep counting |
| E8 | A skill needs ≥ 4 published challenges to reach DEMONSTRATED; otherwise it is capped at PARTIAL with a label |
| E9 | Evidence is labeled unproctored for employers |
| E10 | Thresholds versioned in code (`rules/vN`), not editable in the database |

### Privacy
| ID | Decision |
|---|---|
| P1 | Discoverability is opt-in, off by default; the public link is a separate opt-in |
| P2 | No source code for employers |
| P3 | Organizations need admin approval before searching candidates |
| P4 | Employers see the best result per challenge + aggregates; no list of failed submissions |
| P5 | Account deletion removes personal data. Refined by R5: hard delete, including submissions and source code |
| P6 | Employers never see a student's email |

### Security & infrastructure
| ID | Decision |
|---|---|
| S1 | No domain for now. Local = localhost + env config (Vite proxy). Production = `app.` / `api.` on a purchased domain |
| S2 | Argon2id |
| S3 | Transactional email (Resend) in prod, console in dev; verified email required to submit or search |
| S4 | ₹0 budget. Local Docker execution with production-grade hardening; worker separate from the API; no free-tier VM for execution; execution not exposed publicly until an isolated gVisor VM exists (the `EXECUTION_ENABLED` switch first planned for this was withdrawn, P7-12) |
| S5 | Hidden tests: passed/total + overall verdict only |
| S6 | 5 submissions/min, 100/day per student |
| S7 | Admins created by command-line script only |

### Product
| ID | Decision |
|---|---|
| D1 | One organization per employer account |
| D2 | Email invites |
| D3 | Compare ≤ 4 |
| D4 | No "Run on examples" button in the MVP |
| D5 | C++17, `g++ -O2`, comparison ignores trailing whitespace and trailing newlines |
| D6 | Original challenges, reviewed by you |
| D7 | Initials avatars |
| D8 | Polling with increasing delays |

### Architecture choices made while finalizing (within approved scope; call out if you disagree)
- npm workspaces with `packages/shared` (models + evidence engine) — ADR-3.
- Worker split into `execution` and `jobs` roles; one process in dev — ADR-2.
- No bind mounts in the sandbox; source and inputs are streamed through the container's stdin (first planned as `docker exec`; one container per step since P8-3); public tests always run before hidden tests.
- Evidence writes protected by a per-student seq + transaction (evidence-rules §6). (Built in Phase 9 as a durable mark and one transaction per student: A1.)
- `candidateSearchIndex` read model for discovery — ADR-6. (Deferred in Phase 9: A3.)
- Vitest across all workspaces; Playwright for E2E; mongodb-memory-server replica set.
- Node 26 LTS; JavaScript + zod + JSDoc. React 19, React Router 7, Tailwind CSS v4 (tokens in CSS), Express 5, Mongoose 9 (setup references updated 2026-11-27).

## Approved for Phase 3 (2026-11-27), implemented

| ID | Decision |
|---|---|
| R4 | Access token 15 min; refresh 7 days, rotated on every refresh, stored only as a hash; logout revokes the current session; password changes revoke sessions; password 12–128 characters, no character-class rules; Argon2id; HTTP-only cookies, Secure in production, SameSite, CSRF protection |
| R5 | Account deletion removes the source code, profile, credentials and identifiable submission data (**hard delete**). Only genuinely anonymized aggregates are kept. Pseudonymized records are **not** anonymous. Deletion behavior is documented and applied consistently, including logs and backups under the retention policy (deployment §6) |
| Q1 | Registration never logs in or sets session cookies; the same `202` response for new and existing emails; a verify email for new accounts and a neutral email for existing ones; rate limits |
| Q2 | 7-day rolling refresh, 30-day absolute session limit stored and enforced on the server, never extended by refreshing |
| Q3 | Password change needs the current password, revokes **every** session including the current one, and issues a fresh session to this device |
| Q4 | Bundled list of ~1,000 common passwords, no network calls; source and licence verified; pinned version; attribution kept; deterministic |
| Q5 | Atomic rotation; a 10 s grace window gives duplicates the **same** rotated token; reuse after the window revokes the session; raw tokens never logged; the replay risk documented; refresh coordinated across tabs |
| Q6 | Account deletion in Phase 3 + a security settings page; re-authentication + explicit confirmation; sessions revoked immediately; deletion structure that later modules extend (no speculative steps) |
| A | No automatic login after a password **reset** |
| B | "Password changed" notice email after a change or reset |
| C | Automatic removal of never-verified accounts deferred to Phase 13 |
| D | Review stops at CP4 and CP6 |
| E | `JOB_PAYLOAD_KEY`: email tokens are AES-GCM encrypted inside queue jobs |

### Implementation decisions made during Phase 3 (within the approved scope)

| Decision | Why |
|---|---|
| Sessions split into `sessions` (one per login) + `refreshTokens` (one per rotation) | Needed for Q5's "same rotated token" without storing raw tokens |
| The successor refresh token is **derived** with an HMAC of (old token, per-record salt, secret) | A duplicate request can get the same successor while only hashes are stored |
| The `pw_at` cookie lives as long as the refresh token; the JWT inside still expires after 15 min | Lets the API answer `TOKEN_EXPIRED` (client refreshes) instead of `UNAUTHENTICATED`, and keeps the CSRF token's session binding readable. An expired JWT grants nothing |
| Signed CSRF tokens bound to the session, `GET /auth/csrf` before sign-in, rotated on login, logout, password change, refresh failure and deletion | Prevents cookie tossing and login CSRF, and keeps the browser usable after a session ends |
| Every authenticated request checks the session (and the user) | Revocation takes effect immediately |
| `users.fullName` | Registration needs a name; employers have no profile record |
| Password reset also verifies the email | Using the link proves inbox ownership; it also lets an inbox owner take back an email someone else registered first |
| Rate-limit keys use an HMAC of the email; limits reject with 503 if Redis is down | Keeps personal data out of Redis; brute-force protection can't be bypassed by taking Redis down |
| Per-recipient email cap: 5 per hour (worker) | Stops anyone flooding an inbox through register, resend and forgot |
| Frontend: `GuestOnly`/`RequireAuth` are the only redirects after sign-in/out, and know the reason (signed out / deleted / expired) | Removed two races that sent users to the wrong page |
| In-memory test MongoDB pinned to 7.0.48 (same as Docker) | Tests run on the same database version as development |
| Install scripts denied: `argon2`, `msgpackr-extract`, `mongodb-memory-server`, `fsevents` | Their prebuilt binaries work without the scripts (npm 11 blocks scripts by default) |
| Playwright E2E with its own ports, database and Redis db | Tests the frontend against the real backend without touching development data |

## Approved for Phase 4 (2026-11-27), implemented

| ID | Decision |
|---|---|
| R1 | MVP taxonomy: C++ (language), Data Structures & Algorithms (umbrella), seven topics, eleven claim-only skills (evidence-rules §9). **Trees & Graphs stays one topic** until challenge coverage supports separate evidence |
| R6 | College and degree are free text, with normalized copies for later filtering; a curated list later |
| P4-3 | Skill status `ACTIVE \| INACTIVE`. Inactive skills can't be newly claimed; existing claims and historical evidence stay intact and readable |
| P4-4 | Skills keep `kind`, `aliases` and `languageKey` |
| P4-5 | One primary education entry (institution, degree, field of study, graduation year) |
| P4-6 | Location optional, city/country level only, never a precise address; shown only when provided and visibility permits |
| P4-7 | A verified email is required to turn on discoverability or create a public link; turning off is always allowed |
| P4-8 | Public links use high-entropy random tokens stored only as hashes, revocable and replaceable; `noindex`, `no-store`, 60 requests/min/IP |
| P4-8b | The token travels in the `X-Profile-Token` header (`GET /api/public/profile`), not in the URL path |
| P4-9 | At most 30 claimed skills, enforced atomically |
| P4-10 | No onboarding wizard; a completion checklist and visibility explanations instead |
| P4-11 | `/auth/me` keeps `profile: null`; profile pages call the student API |
| P4-12 | Completion: five items worth 20 % each. It measures completeness only, never proficiency or evidence |

### From the Phase 4 backend review

| Decision |
|---|
| The claim limit uses a transactional counter (`claimedSkillsCount`) with a reconcile command |
| Every transaction that creates or overwrites student data guards on the user document, so it can't race account deletion |
| GitHub and LinkedIn links accept exact hostnames only (country subdomains such as `in.linkedin.com` are rejected); portfolios accept any public https URL |
| The public-profile limit allows requests when Redis is down; auth limits still reject |
| A skill retired while being claimed must not be claimed: claim transactions write to the skill document, accepting that claims of one skill commit one at a time |

### Implementation decisions made during Phase 4 (within the approved scope)

| Decision | Why |
|---|---|
| The public link has its own endpoints (`POST`/`DELETE /students/me/public-link`) | It can be shown only once, so it isn't a simple switch |
| Links are `/p#<token>`; the page keeps the token only in memory | Keeps it out of web-server logs and storage; reloading needs the original link |
| No "preview my public profile" button | Opening the link would record it in the student's browser history |
| The client adds `https://` to bare addresses and mirrors server rules, checked by a parity test | Quick feedback without drift |
| Sign-out, navigation and tab close ask before discarding unsaved edits or an uncopied link; an ended session redirects at once | Prevents accidental loss without keeping private pages on screen |

## Approved for Phase 5 (organizations), implemented

| ID | Decision |
|---|---|
| P5-1 | Rejection sets `REJECTED` with a reason; the owner edits and resubmits (→ `PENDING`) |
| P5-2 | A small admin review page ships in Phase 5 (pulled forward from Phase 13) |
| P5-3 | Admins can suspend and reactivate |
| P5-4 | After approval, name and website are locked; only the description is editable |
| P5-5 | Invitation tokens travel in a request body (`POST /invites/preview`, `/accept`), replacing `GET /invites/:token` |
| P5-6 | Unknown, expired, revoked, used or unusable invitations all answer `400 TOKEN_INVALID` |
| P5-7 | If the only member deletes their account, the organization and its invitations are deleted; an only owner with other members is blocked (`409 LAST_OWNER`) |
| P5-8 | No "delete organization" endpoint; a sole owner can't leave |
| P5-9 | Removing or demoting a member revokes the pending invitations they sent |
| P5-10 | Role changes need an `ACTIVE` organization; removal and leaving work in any status; a suspended organization is otherwise read-only. Confirmed after review: owners can remove members in `PENDING`, `REJECTED` and `SUSPENDED` organizations, so account deletion is never deadlocked |
| P5-11 | Approve and reject send the reviewed `revision`; a changed organization answers `409 STALE_REVIEW` |
| P5-12 | Emails for invitations, approval and rejection (to all owners), none for suspension; the 5/hour cap is per recipient address |
| P5-13 | `/auth/me` keeps `org: null`; the UI calls `GET /organizations/me` |
| P5-14 | Work stopped for review after the backend, and again at the end of the phase |
| P5-15 | Permanently deleting an organization erases the free-text review reasons in its audit entries; the events stay (database-design §2.19) |
| P5-16 | Authentication writes are guarded against account deletion and password changes; no list of deleted addresses is kept |
| R7 | (2026-11-28) A password change or reset that commits before an account deletion cancels it, and the current password must be confirmed again. Once the deletion has committed, neither can happen (auth-design §7.1) |
| P5-17 | (2026-11-28) Only one of several overlapping deletions of an account succeeds, with one `ACCOUNT_DELETED` entry; the others answer `401 UNAUTHENTICATED`. The security page explains a deletion refused because the password changed (auth-design §7.1–7.2) |

### Implementation decisions made during Phase 5 (within the approved scope)

| Decision | Why |
|---|---|
| Every membership, invitation and status transaction writes the organization first | Prevents two changes each counting the other's owner (write skew) |
| Creating an invitation also writes the invited account, if any | Otherwise an invitation sent during a deletion survived it |
| The admin list shows `PENDING` unless another status is asked for | It is the review queue |
| Create, edit and resubmit return `{organization, role}` | One shape for every "my organization" response |
| "Resend" in the UI cancels the invitation, then creates a new one | No new endpoint; one pending invitation per address is kept. If the second step fails, the page says so and refills the form |
| The rejection email links to the app without the reason | Free text stays out of email |

## Approved for Phase 6 (challenges), implemented

| ID | Decision |
|---|---|
| P6-1 | Publishing needs structural checks only; versions show as **not validated**. Phase 8 adds the reference-solution check and validates existing versions before real submissions are judged |
| P6-2 | A content loader plus 3 sample challenges; the other 17 are written before Phase 9 |
| P6-3 | Real challenge content lives outside Git (`content/`); only throwaway demo content is committed |
| P6-4 | `react-markdown` renders challenge text; no raw HTML, no images |
| P6-5 | Published versions are frozen; test cases are immutable records shared between versions |
| P6-6 | Public test cases are the examples; there is no separate examples field |
| P6-7 | Slug and difficulty are fixed at first publication; text, tags, tests and limits may change in a new version |
| P6-8 | 1–5 topic skills chosen; Data Structures & Algorithms added by the server; no language tags |
| P6-9 | Archiving is one way and refused while a draft exists; only never-published challenges can be deleted |
| P6-10 | Challenge administration pages built in Phase 6; retag and regrade stay in Phase 13, validation in Phase 8 |
| P6-11 | Submissions and evaluations will store `challengeVersionId`, replacing test-set and tag version counters |
| P6-12 | Title search is a substring match; several skills mean all of them; a solved/attempted filter waits for submissions |
| P6-13 | Content and test limits as in api-contracts §12.2; execution limits stay open (R3) |
| P6-14 | Student reads limited to 120/min per user, allowed if Redis is down; no admin limit |
| P6-15 | Work stopped for review after the backend, and again at the end of the phase |

### Implementation decisions made during Phase 6 (within the approved scope)

| Decision | Why |
|---|---|
| Edits to a draft's text, limits and solution aren't audited; every other challenge action is | The audit records what students can be affected by, and test changes; drafts change often |
| A topic retired after tagging may stay in a draft but blocks publishing; a retired topic can't be newly added | Editing stays possible, and nothing publishes with a retired tag |
| The loader replaces only versions it published itself, and never deletes | Files can't overwrite work done in the app |
| Raw HTML in challenge text is shown as text rather than dropped | `std::vector<int>` written outside code stays readable, and nothing is interpreted |
| After a stale save, the editor keeps the person's edits on the latest draft and names clashes | No one's typing is lost, and nothing is overwritten unnoticed |
| Challenge pages are downloaded when first opened | Signing in doesn't download the Markdown library |

## Approved for Phase 7 (submissions and queue), implemented

| ID | Decision |
|---|---|
| P7-1 | Submissions are accepted and stored only. The product ships no evaluation handler, so they stay queued; scripted handlers exist only in tests |
| P7-2 | A plain code editor now; Monaco may replace it later |
| P7-3 | The submission document is the queue's outbox |
| P7-4 | MongoDB owns the limits: at most 3 coordination claims per record, never reset. Job id `submission-<id>`, `attempts: 1`, finished jobs removed. Delivery never uses a claim |
| P7-5 | A recovery sweep on a timer in the jobs worker, every 15 s (configurable) |
| P7-6 | A submission names the version read; a stale one gets `409 CHALLENGE_UPDATED` and is never moved to another version |
| P7-7 | A submission is accepted when its transaction snapshot shows the requested version published and current, and stays pinned to it. An overlapping archive doesn't invalidate it, so it may commit after the archive. No challenge write guard: submissions don't contend, and the result is serializable. Confirmed after the post-implementation audit (2026-11-29) |
| P7-8 | States `QUEUED`, `PROCESSING`, `INTERNAL_ERROR`; no `RETRY_PENDING`; processing state is separate from verdict, which stays null |
| P7-9 | One history endpoint, filtered by `?challenge=`; no source code in it |
| P7-10 | A student can read the public parts of the version they submitted against, even after replacement or archiving |
| P7-11 | A retry is a new submission of the same code and version; allowed after archiving; needs a verified email and counts towards the limits |
| P7-12 | No `EXECUTION_ENABLED` setting |
| P7-13 | Fix the development index bug: create missing indexes after connecting, never drop; production only reports |
| P7-14 | Solved/attempted filters are deferred |
| P7-15 | Unsubmitted code is kept in memory only |
| P7-16 | Milestones run in sequence with one checkpoint report after the backend |

### Implementation decisions made during Phase 7 (within the approved scope)

| Decision | Why |
|---|---|
| The API's email queue uses the same recovering producer as submissions, still set up at start-up (found in the audit) | A Redis drop during set-up stopped every email until a restart |
| P7-17: a client `requestId`, unique per student, makes submitting repeatable | A lost response can't create a duplicate, and two clicks can't either |
| One retry per submission | Repeating a retry is harmless; a failed retry can itself be retried |
| Every claim counts, including one ended by a worker restart or shutdown | One simple rule; the count can only go up. Revisit with real run times in Phase 8 |
| No `evaluations` collection yet | It would have no writer; its design is in database-design §2.13 |
| Submit and retry count refused and repeated requests towards the limits | The limit protects the endpoint, whatever the outcome |
| Reading submissions is limited to 240/min per student, allowed if Redis is down | Status polling stays well below it |
| Another account signing in, signing out or deleting the account discards unsubmitted code; an expired session keeps it | Nobody sees another person's code, and a timeout loses nothing |

## Approved for Phase 8 (code execution), 2026-11-30, implemented

Local development only. Nothing here approves public code execution.

| ID | Decision |
|---|---|
| P8-1 | Student code runs in a dedicated Lima VM (`proofwork-sandbox`): no host mounts, no access to the host's loopback services, outbound network blocked, only the Docker socket forwarded. The default Colima VM is not used, because it mounts the home directory writable |
| P8-2 | gVisor (`runsc`) is the only container runtime. If it can't enforce a required control, work stops for a decision |
| P8-3 | A fresh container for the compile and for every test (replaces one container per submission) |
| P8-4 | **R3 settled.** Compile: 10 s CPU, 30 s wall, 512 MiB without swap, 1 CPU, 64 processes, 128 MiB workspace, binary ≤ 16 MiB, stored diagnostics ≤ 16 KiB. Per test: CPU = the version's time limit, wall = 2 × limit + 1 s, container memory = memory limit + 64 MiB (judged against the limit), 1 CPU, 32 processes, 32 MiB workspace, output ≤ 4 MiB. Per submission: 60 s of program run time, 5 min platform deadline, 1 evaluation at a time (at most 2) |
| P8-5 | Replaces P7-4's limit of 3 claims: at most **10 claims**, and at most **3 faults**, counted only when an evaluation fails while the sandbox is healthy. An unhealthy sandbox pauses the consumer, so outages use no claims. Shutdown and lease expiry add no fault. The wait before a retry doubles from 15 s, up to 5 min |
| P8-6 | Grading is gated, not publishing: the worker checks each published version's reference solution in the sandbox, and a submission is graded only against a validated version. Otherwise it stays queued. Recording `validatedAt`, once, is the only change a published version allows |
| P8-7 | S5 is unchanged: for hidden tests a student sees only passed/total and the overall verdict |
| P8-8 | `INTERNAL_ERROR` stays a processing state with a null verdict. No evaluation record is stored for it |

### From testing the real sandbox (2026-11-30)

| ID | Decision |
|---|---|
| P8-9 | Replaces parts of P8-4. Under gVisor a fast-allocating program can get its whole container killed before anything measures it, and Docker's out-of-memory flag is often missing. So a container gets **256 MiB** above the memory limit (a program is still judged against the limit), for a test and for the compile (limit 512 MiB). If a container still dies without a report from such a kill (exit 137), that step runs **once more**: a measured excess, or the same death followed by a passing health check, is the memory verdict (`MEMORY_LIMIT_EXCEEDED`; for the compiler, `COMPILATION_ERROR`). Anything else is a platform failure. Accepted risk: two outside kills of the same step would be reported as memory. **One evaluation at a time**, so the 2 GiB VM can't run short; there is no concurrency setting |
| P8-10 | gVisor limits a program's main stack to 128 MiB. The stack limit is the smaller of the memory limit and 128 MiB; deeper recursion is a `RUNTIME_ERROR`. Shown with a challenge's limits |

### Implementation decisions made during Phase 8 (within the approved scope)

| Decision | Why |
|---|---|
| The runner filters the program's system calls so it can't signal or change process 1 | Testing showed gVisor, unlike Linux, lets a program kill or stop it, erasing its own result. This only adds a restriction |
| A compile stopped for wall time while holding a terminal device is a `COMPILATION_ERROR` | `#include "/dev/ptmx"` stalls the compiler for ever; without this the code could avoid a verdict. Other stalls stay platform failures |
| Students see time and memory from public tests only, and exit code or signal only when the first failure is public | A program chooses them, so on a hidden test they could carry hidden data out (S5) |
| The sandbox runs one container at a time per worker process, whoever asks | Grading and validation share the VM's memory (P8-9) |
| Published versions are checked once per sandbox image; a failed one isn't retried by itself | A new image is verified; a broken version doesn't loop. Administrators can ask again (audited) |
| Validation records keep the compiler's messages (administrators only) | A solution accepted by another compiler can't be fixed without them |
| Compiler stack 64 MiB; submission stack as P8-10 | Deep template or constant evaluation stays bounded |
| The sandbox VM and image take packages from the snapshot the base image was built from (`20261123T000000Z`) | The earlier snapshot didn't match the base image |
| A stopping worker waits up to 5 s for its container to be removed | A process exit could otherwise leave it until the next sweep |
| The grading browser tests are a separate command (`test:e2e:exec`) | The ordinary E2E run needs no sandbox VM |

## Approved for Phase 9 (evidence), 2026-12-01, implemented

| ID | Decision |
|---|---|
| P9-1 | A challenge is available for a skill when it is `PUBLISHED` and its current version is validated and tagged. Archived ones don't count; their passes stay. Replaces the earlier coverage definition |
| R2 | **No breadth rule** for UMBRELLA/LANGUAGE skills |
| P9-2 | Minimal employer discovery now (search by skill and status, candidate evidence). Filters, sort options, compare, shortlist and notes stay in Phases 11–12 |
| P9-3 | The public link shows the real status of claimed skills and nothing new |
| A1 | A durable mark in MongoDB processed by the jobs worker; no BullMQ queue |
| A2 | Store facts only; derive status at read time |
| A3 | No status history and no `candidateSearchIndex` yet |
| A4 | The rules version is sticky per student; only an audited recalculation changes it |
| A5 | A retired skill counts only earlier submissions; its availability is frozen at retirement |
| A6 | Employers see profile fields, claimed and evidenced skills, counts and difficulty mix, and passed challenges (title, difficulty, version, date). No submission ids, attempts, scores, failed challenges, email or code |
| A7 | Discovery requires 1–5 skills |
| A8 | The archive dialog warns when a skill would drop below 4 |

## Approved for Phase 11 (employer discovery), 2026-12-04, implemented

| ID | Decision |
|---|---|
| P11-1 | Search stays by skill and minimum status; the phase improves the interface only. Name search, profile filters and sort options are deferred, unscheduled |
| P11-2 | Employers see the same Demonstrated requirements list students see |

## Approved for Phase 12 (shortlist, notes, comparison), 2026-12-04, implemented

| ID | Decision |
|---|---|
| P12-1 | Removing a candidate from the shortlist keeps the organization's notes, hidden until the candidate is saved again |
| P12-2 | No `/compare` endpoint: the comparison reads the candidate detail once per selected candidate |
| P12-3 | At most 50 notes per candidate per organization; edits name a `revision` so they can't silently replace another |

Still to decide before real users: how long notes are kept, and how a student's request to see or erase notes about them is handled. Notes are free text and students can't see them.

## Approved for Phase 13 (administration and operations), 2026-12-04, implemented

| ID | Decision |
|---|---|
| P13-1 | Administrators can suspend and reactivate students and employers, never administrators |
| P13-2 | The skill taxonomy is read-only in the admin pages; the seed file stays the way to change it |
| P13-3 | "Recalculate all" is stored as a job and run in batches by the worker; the command line stays synchronous |
| P13-4 | Retroactive re-tag, regrade, requeue and a source-code view are deferred, unscheduled |
| P13-5 | Suspending an account revokes the pending, unexpired invitations it created; reactivating does not restore them (raised as D1 in the Phase 12/13 review, resolved 2026-12-04) |

Also decision C: removing never-verified accounts was deferred to Phase 13 and is still not built.

## Open — need your approval before the relevant phase

None.

## Deferred (decided at Phase 14, no action now)
- D-later-1: For a no-domain demo, proxy `/api` through the static frontend host vs. buying a domain first.
- D-later-2: Choice of free hosting platforms for frontend/API/Redis, depending on the free tiers available then.
- D-later-3: Execution VM provider and size, when budget exists.
