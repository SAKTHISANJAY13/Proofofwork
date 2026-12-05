# Authentication & Authorization

> **Status:** implemented in Phase 3. It covers decisions R4, R5, Q1–Q6 and A–E (see [open-decisions.md](open-decisions.md)).
>
> Code:
> - backend: `backend/src/modules/auth/`, `backend/src/modules/users/`, `backend/src/middleware/`, `backend/src/lib/`
> - frontend: `frontend/src/services/http.js`, `frontend/src/services/sessionRefresh.js`, `frontend/src/features/auth/`

## 1. Credentials

- **Password hashing: Argon2id** (`argon2` package).
  - Parameters follow OWASP: `memoryCost 19456 KiB, timeCost 2, parallelism 1`.
  - Passwords are NFKC-normalized before hashing, so visually identical input matches.
  - If the parameters ever change, a password is rehashed on its next successful login.
- **Password policy (R4, Q4).** The same pure, deterministic check runs in `backend/src/modules/auth/passwordPolicy/`:
  - **12–128 characters**, counted as Unicode code points after NFKC. Emoji and other multi-byte characters count once.
  - **No character-class rules.** Passphrases are welcome.
  - Rejected if it's on the bundled blocklist of the **1,000 most common passwords of 12+ characters**, compared case-insensitively.
  - Rejected if it equals the email address or the part before the `@`.
  - Rejections return `400 WEAK_PASSWORD` with the reason. The HTTP validator also caps raw input at 512 characters before it reaches Argon2.
- **Blocklist source.** SecLists (MIT), pinned to commit `01bd31a9…`, file `xato-net-10-million-passwords-1000000.txt`.
  - `build-blocklist.js` regenerates a byte-identical file from that commit. The source, licence text and data provenance are recorded in its `NOTICE` file.
  - Password checks never make network calls.
- **No account enumeration.**
  - Login returns the same `401 INVALID_CREDENTIALS` for an unknown email and a wrong password.
  - For unknown emails it still runs a password check against a dummy hash, so response time doesn't reveal which emails exist.
  - Register, forgot-password and resend never reveal whether an email exists (§6).

## 2. Sessions, tokens and cookies

### 2.1 Data model

Defined in `packages/shared/src/models/`:
- **`sessions`:** one per login. Its `_id` is the `sid` in access tokens.
  - `absoluteExpiresAt = login + 30 days` is **immutable**: any update that touches it throws.
  - Also holds `revokedAt`, `revokeReason` and `lastRefreshedAt`.
- **`refreshTokens`:** one per issued refresh token. Raw tokens are **never stored**, only:
  - `tokenHash` (SHA-256) and a random `salt`
  - `generation` and `expiresAt = min(issued + 7 days, session.absoluteExpiresAt)`
  - `rotatedAt` and `replacedByHash`

### 2.2 Cookies

| Cookie | Content | Cookie lifetime | Flags | Path |
|---|---|---|---|---|
| `pw_at` | JWT `{sub, sid, role, iss: proofwork-api, aud: proofwork-web}`, HS256 with `JWT_ACCESS_SECRET`. **The JWT itself expires after 15 minutes** | same as the refresh token | HttpOnly, SameSite=Lax, Secure in prod | `/api` |
| `pw_rt` | Opaque 256-bit random refresh token | until its `expiresAt` (≤ 7 days, never past the 30-day cap) | HttpOnly, **SameSite=Strict**, Secure in prod | `/api/auth` |
| `pw_csrf` | Signed CSRF token (§3) | browser session | **readable by JS** (double submit), SameSite=Lax, Secure in prod | `/` |

**Why `pw_at` lives longer than the 15-minute JWT inside it** (an implementation decision):
- An expired JWT still in the browser lets the API answer `TOKEN_EXPIRED`, which the client refreshes on, rather than a generic `UNAUTHENTICATED`.
- It also lets the API read the session id that the CSRF token is bound to (§3).

An expired JWT grants no access: `authenticate` rejects it.

### 2.3 Lifecycle

```text
login ─► ACTIVE ─refresh (rotate)─► ACTIVE …   each new token: expiresAt = min(now + 7 d, absoluteExpiresAt)
          ├─ logout ───────────────────► REVOKED (LOGOUT)
          ├─ password change / reset ──► REVOKED (PASSWORD_CHANGED / PASSWORD_RESET), all sessions
          ├─ rotated token reused after grace ► REVOKED (REFRESH_REUSE)
          ├─ account deletion ─────────► REVOKED (ACCOUNT_DELETED), then the record is deleted
          ├─ no refresh for 7 days ────► ended (token expired)
          └─ 30 days after login ──────► ended (absolute; refreshing never extends it)
```

### 2.4 Refresh: atomic rotation with a 10-second grace window (Q5)

**The requirement.** If one tab sends the same refresh token twice, for example two requests in flight at once, both requests must get **the same** new token. The server must never mint a second token from an old one.

**The difficulty.** The server stores only token hashes, so it can't look up the raw token it issued a moment ago. Instead, the successor is **derived** deterministically:

```text
successor = base64url(HMAC-SHA256(TOKEN_HMAC_SECRET, "refresh-successor:" ‖ rawToken ‖ ":" ‖ record.salt))
```

Recomputing it needs all three of these together:
- the raw old token, which only the client has
- the record's salt, which is in the database
- the server secret

So a database leak alone can't produce tokens, and neither can a leaked secret alone.

**Steps for `POST /auth/refresh`:**

1. Look up `sha256(cookie)`.
   - **Unknown token:** `401 REFRESH_INVALID`. Nothing is revoked, because an unknown token can't be tied to a session.
   - **Session problem:** `401` if the session is revoked or past `absoluteExpiresAt`, if the user isn't `ACTIVE`, or if the token is past its `expiresAt`.
2. **Claim the token**, inside a transaction:
   - `updateOne({_id, rotatedAt: null}, {rotatedAt: now, replacedByHash: sha256(successor)})`
   - insert the successor record (generation + 1, new salt)
   - update `session.lastRefreshedAt`

   Concurrent claims conflict, and the transaction is retried. Exactly one request flips `rotatedAt`.
3. **If the claim succeeded:** set the new `pw_rt` (the successor) and a new `pw_at`.
4. **If the claim failed** (the token was already rotated):
   - **Grace applies when all of these hold:**
     - the token was rotated **≤ 10 s** ago
     - recomputing the successor reproduces `replacedByHash`
     - the successor exists and hasn't itself been rotated
     - the session is still active

     The request then gets **the same successor** and a newly signed `pw_at` with the same `sid`.
   - **Otherwise this is reuse.** The session is revoked (`REFRESH_REUSE`) and the server logs `{event: refresh_token_reuse, sessionId, userId}`. The log never includes token values. Response: `401`.
5. **Any failure:** the session cookies are cleared, and an anonymous CSRF token is issued so the browser can sign in again.

**Remaining risk, accepted with Q5.** An attacker who steals a refresh token and uses it within 10 seconds of the real client's refresh gets the same successor as the client. That window is bounded:
- the next rotation after the window detects the reuse
- the 30-day absolute cap still applies

The alternative was false logouts for people with several tabs open.

### 2.5 Logout, password change, password reset

| Action | Server behavior |
|---|---|
| **Logout** | Revoke the session. It's found from `pw_at` (an expired but correctly signed JWT is fine) or from `pw_rt`. Clear the session cookies and issue an anonymous CSRF token. Always `204`, and repeating it is harmless |
| **Change password (Q3)** | Requires `currentPassword`. In one transaction: new hash and `passwordChangedAt`, revoke **every** session including the current one, then create a **new session for this device**. New cookies and CSRF token. Queues a `PASSWORD_CHANGED` notice email (decision B). Other devices fail on their next request |
| **Reset password** (email link) | In one transaction: consume the single-use token, set the new hash, cancel other reset tokens, revoke **all** sessions (`PASSWORD_RESET`), and set `emailVerifiedAt` if it was empty (using the link proves inbox ownership). **No automatic login** (decision A). Queues `PASSWORD_CHANGED` |

A weak new password is checked **before** the reset token is consumed, so the link still works for a second try.

**Writes follow the check.** Sign-in and change password verify the password, then write in a transaction that matches the account only if it is still `ACTIVE` with the same `passwordChangedAt` (database-design §2.6b). A sign-in with the old password that overlaps a reset creates no session (`401 INVALID_CREDENTIALS`), and of two simultaneous password changes only the first applies.

## 3. CSRF

Cookies are sent automatically, so cross-site request forgery is blocked explicitly:

1. **SameSite:** `Lax` on `pw_at`, `Strict` on `pw_rt`.
2. **Signed double-submit token:** `pw_csrf = "<nonce>.<HMAC(CSRF_SECRET, nonce:sid|anon)>"`.
   - Every POST, PUT, PATCH and DELETE must send `X-CSRF-Token` equal to the cookie.
   - The signature must also verify for the caller's **current** session. The session id comes from `pw_at`, accepting an expired but correctly signed JWT; with no session it's `anon`.
   - So a token planted by another site or a sibling subdomain, or a token from another session, is rejected.
3. **Getting a token:** `GET /api/auth/csrf` issues one before sign-in. That means login and register are protected too, which prevents an attacker silently logging you into *their* account.
4. **Rotation:** the token is replaced on login, logout, password change, refresh failure and account deletion.
5. **CORS:** only `FRONTEND_URL`, with credentials. No wildcards.
6. **JSON only:** a state-changing request with a non-JSON body gets `415`. HTML forms can't send JSON.

The frontend sends the header automatically. When it gets `CSRF_INVALID`, it fetches a new token and retries exactly once.

## 4. Local vs production cookie setup

| | Local (no domain needed; S1) | Production |
|---|---|---|
| Origins | Browser → `http://localhost:5173`. Vite forwards `/api` → `http://localhost:4000`, so the browser sees **one origin** | `https://app.<domain>` and `https://api.<domain>`: same site |
| `COOKIE_SECURE` | `false` | `true`. Startup is refused in production otherwise |
| Cookie domain | host-only | host-only on `api.<domain>` |
| CORS | `FRONTEND_URL=http://localhost:5173` (for direct calls; the Vite proxy needs none) | `FRONTEND_URL=https://app.<domain>` |
| `TRUST_PROXY` | `0` | the number of reverse proxies, so `req.ip` (used for rate limits) is correct |

Everything comes from environment variables, so buying a domain needs no code changes.

**Known problem with the production column (Phase 15; not tried on a host).** The page reads the CSRF token from `document.cookie`, and `pw_csrf` is host-only on the API's host, so a page on `app.<domain>` couldn't read it. Serve the app and `/api` on one origin (deployment §4), or decide on a change before using two subdomains.

## 5. Request authentication

The `authenticate` middleware, on every protected request:
1. **Verify the JWT:** signature with the algorithm **pinned to HS256** (which rejects `alg: none`), issuer, audience, and expiry against the server clock.
   - Expired → `401 TOKEN_EXPIRED`.
   - Missing or invalid → `401 UNAUTHENTICATED`.
2. **Load the session:** it must exist, be unrevoked, be before `absoluteExpiresAt`, and belong to the token's user.
3. **Load the user**, selecting only the fields needed. It must be `ACTIVE`; otherwise `403 ACCOUNT_SUSPENDED`.
4. **Set `req.user = {id, role, emailVerified, sessionId}`.** The role comes from the **database**, not from the token.

Steps 2 and 3 cost two indexed lookups per request. In return, logout, password changes, suspension and deletion take effect **on the next request** instead of when the access token expires. This extends ADR-10 to cover the session too.

### 5.1 Suspension (Phase 13)

An administrator suspends a **student or employer** with a reason, in one transaction: the acting administrator is guarded; the account moves `ACTIVE` → `SUSPENDED` (also bumping `dataVersion`, so guarded writes still in flight conflict and then fail); every session is revoked (`SUSPENDED`); unused password-reset tokens are deleted; every pending, unexpired organization invitation the account created is revoked (P13-5); the action is audited.

- Access and refresh tokens stop on the next request. Sign-in answers `403 ACCOUNT_SUSPENDED` (only after a correct password). Forgot-password stays silent.
- The account disappears from discovery, shortlists and its public link, which check status live.
- Reactivation allows signing in again; no session and no revoked invitation is restored.
- Accepted, expired and already revoked invitations are left unchanged. An invitation accepted before the suspension commits stays accepted, and that membership is not removed.
- **Administrators can never be suspended**, so the last one can't be locked out. No endpoint changes a role.
- An owner may be suspended even if no other active owner remains; the admin page warns and links to organization suspension.
- Known limits: a suspended person can't delete their own account (an operator has to be asked), and a co-owner's deletion still counts a suspended owner as an owner. No email is sent.

## 6. Registration and email (Q1, decision E)

### 6.1 Registration never reveals whether an email exists

`POST /auth/register` always returns the **same** `202 {"data":{"message":"Check your email to continue."}}` and **never sets session cookies**.

- The password is checked and hashed **every time**, so new and existing emails take a similar time to answer.
- What the inbox receives depends on the account:

| Email state | What happens |
|---|---|
| New | User created (unverified), verify token issued, `VERIFY_EMAIL` email |
| Existing, unverified | New verify token (older ones cancelled), `VERIFY_EMAIL` email |
| Existing, verified | Nothing changes. A neutral `ACCOUNT_EXISTS` email explains how to sign in or reset the password |

- If the email queue is down, new and existing emails both get the same `503`, so even a failure reveals nothing.
- `forgot-password` always returns `204`. A queue failure there is logged, not returned: a `503` that only registered emails could trigger would reveal them.
- Unverified users **can** sign in. `requireVerified` blocks submitting code and searching candidates (S3).

### 6.2 Email tokens and delivery

| Flow | Token | TTL | Single use | Older tokens |
|---|---|---|---|---|
| Verify email | `authTokens(VERIFY_EMAIL)` | 24 h | yes | cancelled when a new one is issued |
| Reset password | `authTokens(RESET_PASSWORD)` | 30 min | yes | cancelled when a new one is issued |

**Tokens.** Each is a 256-bit random value. The database stores only its SHA-256 hash. Unknown, used, cancelled and expired tokens all get the same `400 TOKEN_INVALID`.

**What goes into an email job.**
- The API queues one strict shape per kind of email, where `sealedToken` is the raw token encrypted with **AES-256-GCM** using `JOB_PAYLOAD_KEY` (decision E):

| Templates | Job |
|---|---|
| `VERIFY_EMAIL`, `RESET_PASSWORD` | `{template, userId, sealedToken}` |
| `ACCOUNT_EXISTS`, `PASSWORD_CHANGED` | `{template, userId}` |
| `ORG_APPROVED`, `ORG_REJECTED` | `{template, userId, orgId}` |
| `ORG_INVITE` | `{template, inviteId, sealedToken}` (the recipient may have no account) |

- **Redis never holds an email address or a plaintext token.** The shared zod schema rejects any other field.
- Jobs are removed from Redis once finished.

**When Redis fails under the API.**
- A job that can't be queued fails its request (a best-effort notice is only logged, and a failed invitation is revoked). The API never retries or replays it, so Redis failing adds no second copy of an email.
- The email queue is set up when the API starts. If Redis drops during that step, the queue replaces itself (submission-lifecycle §3): no restart is needed.
- While a queue is still being set up and Redis is away, a send waits, and is queued once when Redis returns. Once set up, a send fails at once.

**What the jobs worker does with a job** (repeated on every attempt).
1. Validates the payload.
2. Finds the recipient: the user by `userId`, or the address on the invitation. A deleted account, or an invitation that is no longer pending and unexpired, drops the job.
3. For organization emails, drops the job unless the organization still has the status the email describes (`ACTIVE` for approval and invitations, `REJECTED` for rejection).
4. Enforces at most **5 emails per address per hour** across all templates. The Redis counter key is an HMAC of the address. A failed attempt doesn't count.

Before sending a verification or reset link it also checks that the stored token is unused and unexpired; retries and delivery are in deployment §5a.
5. Decrypts the token. Decryption fails loudly if the payload was tampered with.
6. Sends the email.

**Known limit: the lookup/send race.** Steps 2 and 3 read the database and step 6 sends, with no lock between them (a database transaction can't include sending mail). Whatever changes in that gap, normally milliseconds, is not seen:

| Changes in the gap | Result |
|---|---|
| The account is deleted | That one email still goes to the address. Its link, if any, is dead: deletion removed the token. Later jobs and retries are dropped |
| An invitation is revoked, replaced or accepted, or its organization is suspended or deleted | The email is still sent. Accepting its link fails with `TOKEN_INVALID` |
| An approved organization is suspended, or a rejected one is resubmitted | The now out-of-date notice is still sent |

This is accepted: no email grants access by itself, because every link is checked again when it is used. The window is stated by tests in `worker/src/processors/email.test.js`. A slow mail transport (Phase 15) does not widen it, since the checks run immediately before the send.

**Links put the token in the URL fragment,** for example `APP_BASE_URL/verify-email#token=…`.
- Browsers never send the fragment to a server, so tokens can't appear in access logs or `Referer` headers.
- The page reads the token, removes it from the address bar, and sends it to the API exactly once (even under React StrictMode).
- The API also sends `Referrer-Policy: no-referrer`.

**Transports** (`EMAIL_TRANSPORT`):
- `console` (development only; startup is refused in production): prints the email straight to stdout, not through the logger.
- `none`: sends nothing. Email jobs wait in the queue and the rest of the jobs role runs. It must be chosen; it is never a fallback.
- `resend`: production, planned; not built.

### 6.3 Invitation tokens

| Concern | Handling |
|---|---|
| Generation | 256-bit random; only its SHA-256 is stored; 7 days; leaves `PENDING` exactly once |
| Email job | The invitation id and the token sealed with AES-GCM; no address |
| Link | `APP_BASE_URL/invite#token=…`: the fragment never reaches a server |
| Browser | Kept in memory only (so it survives signing in), removed from the address bar, never in storage or history. A reload forgets it: reopen the email |
| API | Only in a request body (P5-5). Request bodies aren't logged, including malformed and oversized ones. Responses never contain a token or its hash |
| Preview (public) | Organization name, role, masked address, expiry. 30 / 15 min per IP |
| Accept | A signed-in, verified employer **whose address matches**. A refusal doesn't use the invitation up |
| Unusable | Unknown, expired, revoked, used, or organization not `ACTIVE`: the same `400 TOKEN_INVALID` (P5-6) |

The `console` email transport prints links, including invitation links, to the worker terminal. It is refused in production.

## 7. Account deletion (Q6, R5)

`DELETE /api/users/me` with `{password, confirm: "DELETE"}`:

1. **Admins:** `403`, since admin accounts can't be deleted through the API.
2. **Re-authentication:** the password is verified (`401` if wrong). The route is rate limited.
3. **Check, then revoke:** a step may refuse first (the only owner of an organization with other members gets `409 LAST_OWNER`, nothing changes). Then every session is revoked, only if the password is still the verified one (§7.1), and that change is committed **before** anything is deleted. If a later step fails, every device is still signed out. (If the other owner steps down between the check and the transaction, it aborts: the account is kept, signed out.)
4. **One transaction** runs the ordered steps in `ACCOUNT_DELETION_STEPS` and writes an audit entry `{action: ACCOUNT_DELETED, role, at}` with **no user id or email**. The last step removes the account only if it is still there with the verified password (§7.1, §7.2). If any step fails, nothing is deleted.
5. **Response:** `204`. Session cookies are cleared and an anonymous CSRF token is issued.

**Deletion is a hard delete; nothing is merely marked as deleted (R5).** Pseudonymized records count as personal data. Implemented steps: `refreshTokens`, `sessions`, `authTokens`, `submissions` (source code included), `studentSkills`, `studentProfiles` (including the public-link hash), `organizationMembership`, `organizationReferences`, `auditReferences` and the `users` record (database-design §4).

**Extension rule for later phases.** Every module that stores personal data must:
- add its own step to `ACCOUNT_DELETION_STEPS`, and
- extend the "no leftovers" tests. They seed the user's data, delete the account, then search **every collection** for the user's id, email, session ids, token hashes, profile id and text, public-link hash, claim ids and organization references.
- if it writes data linked to a user, use a user guard (database-design §2.6b), so a write racing deletion can't recreate data. Authentication operations are covered the same way (`authDeletionRaces.test.js` forces both orders).

### 7.1 A password change or reset during a deletion

**Policy (R7): a deletion is authorized by the password it verified, and whichever commits first wins.** If a change or reset commits before the deletion does, the deletion is refused and the current password must be confirmed again. So an owner who resets a stolen password stops a deletion that was confirmed with the old one.

| The change or reset commits… | Result |
|---|---|
| Before the password check | The old password is simply wrong: `401 INVALID_CREDENTIALS`; nothing changes |
| After the check, before sessions are revoked | The deletion is refused (`401 INVALID_CREDENTIALS`, `details.reason: PASSWORD_CHANGED`) and revokes no session |
| After sessions are revoked, before the deletion commits | The deletion is refused the same way, and nothing is deleted or recorded as deleted. Sessions it revoked stay revoked; a change keeps the new session it issued |
| Not before the deletion commits | The change or reset doesn't happen: `401 UNAUTHENTICATED` for a change, `400 TOKEN_INVALID` for a reset |

How it holds: the account's `passwordChangedAt` is read with the password hash. Revocation runs in a transaction that first writes the account only if that value is unchanged (`lockUser`), and the last deletion step removes the account only if it is unchanged. A change or reset writes the same document, so one running at the same time conflicts, and whichever commits second retries and sees the other's result. `authDeletionRaces.test.js` forces each order.

The security page uses `details.reason` to say that the account wasn't deleted because the password changed, clears the password field and asks for it again; without it, the password is reported as incorrect.

### 7.2 Overlapping deletions

**Only one deletion of an account succeeds.** Another one running at the same time answers `401 UNAUTHENTICATED`, the same as a request for an account that no longer exists. The last step removes the account or throws, so the losing transaction rolls back completely: organization cleanup happens once, and exactly one `ACCOUNT_DELETED` entry (and one of any organization entry) is written. If the first deletion fails and rolls back, the other can still succeed.

### 7.3 Data outside the database

Covered in [deployment.md §6](deployment.md#6-data-retention-and-deletion):
- email jobs for deleted users are dropped when they run (§6.2 describes the one narrow exception)
- Redis rate-limit counters are keyed by IP address, a keyed hash of an email, or a user or organization id, and expire with their window (at most 24 hours, the per-organization invitation limit)
- logs and backups follow the retention policy

Since Phase 9 the deletion steps also hard-delete `skillEvidence` and `evidenceStates` and remove the student from audit targets. Recalculation never creates a state, so nothing brings evidence back.

Candidate data (`/api/candidates`) needs an `ACTIVE` organization and a student who is discoverable and active, checked on every request.

## 8. Authorization model

**Layer 1: role (route level).**
- `requireRole('STUDENT' | 'EMPLOYER' | 'ADMIN')` (`middleware/authorize.js`).
- A user has exactly one role, and `role` can't be changed after creation.
- Self-registration offers only STUDENT or EMPLOYER. ADMIN comes only from the CLI (S7).

**Layer 2: state gates (route level).**
- `requireVerified`: `emailVerifiedAt != null`, otherwise `403 EMAIL_NOT_VERIFIED`. Built in Phase 3. Applied to organization creation, invitation create and accept (Phase 5); and to submitting and retrying (Phase 7); Phase 11 applies it to all `/candidates`.
- `requireActiveOrg` (built in Phase 5): loads the caller's own membership and organization and requires `status === ACTIVE`, otherwise `403 ORG_NOT_ACTIVE`. It is applied to `/candidates` and to shortlists and notes (Phases 11 and 12); shortlist writes re-check membership and status inside their transaction.

**Layer 3: resource policies** (service level, `lib/policies.js`, added by the phases that need them). Organization routes check membership in middleware (`requireOrgMember`) before reading the body, and again inside the transaction that writes:

| Policy | Rule |
|---|---|
| Submission ownership (Phase 7) | every query filters by `studentId` = the session's user, otherwise **404** |
| `assertOrgMember(userId, orgId, {roles, session})` | membership exists for that organization, otherwise **404**; lacking the role, `403` |
| `assertCandidateVisible(studentId)` | profile `discoverable`, user ACTIVE (a live check, not the search index), otherwise **404** |
| `assertNotLastOwner(orgId, session)` | after a demotion, removal or departure, an owner must remain, otherwise `409 LAST_OWNER` |
| `assertNoteEditable(user, note)` | author (edit); author or OWNER (delete) |

`:orgId` in a URL is never trusted on its own: it must equal the caller's membership `orgId`.

**Layer 4: serializers** decide exactly which fields leave the server. For example, `toUserView` can never emit `passwordHash`, and `toPublicProfileView` builds the public profile field by field.

**Own data (Phase 4).** `/students/me/*` applies `authenticate` + `requireRole('STUDENT')` to the whole router. No route takes a user id, so ownership is the session's user by construction. Turning discoverability on and creating a public link also require a verified email (P4-7).

**Link-token access (Phase 4).** `GET /public/profile` has no session. The credential is the 256-bit token in `X-Profile-Token`, looked up by hash; the owner must be an `ACTIVE` student, otherwise a uniform 404 (api-contracts §5).

**Authorization-matrix test** (`backend/src/test/authzMatrix.test.js`): every route × {anonymous, unverified student, student, employer, admin, suspended}. Each later phase adds its routes to it. `organizationMatrix.test.js` adds the relationships: owner, recruiter, another organization's owner, and owners of pending, rejected and suspended organizations, including cross-organization ids.

### Organization permissions (Phase 5)

| Action | Owner | Recruiter | Organization status |
|---|---|---|---|
| View the organization and member list (with emails) | ✓ | ✓ | any |
| Edit details | ✓ | — | name and website until approval; description until suspension |
| Resubmit for review | ✓ | — | `REJECTED` |
| Invite; change a role | ✓ | — | `ACTIVE` |
| List and revoke invitations; remove a member | ✓ | — | any |
| Leave | ✓ (not the last owner) | ✓ | any |

Members of other organizations get `404`; students and admins `403`. Admins review organizations (approve, reject, suspend, reactivate) but never manage membership. Creating an organization, inviting and accepting need a verified email.

### Challenge access (Phase 6)

- **`/api/admin/challenges`**: `authenticate` → `requireRole('ADMIN')` on the whole router. Its 5 MB body parser runs only after that check; every other route keeps the 100 KB limit, which also applies to any other spelling of the path. Responses are `no-store`.
- **`/api/challenges`**: any signed-in, active account; unverified ones too. Published content only: a never-published challenge answers `404`, an archived one `410`.
- **Hidden data.** Hidden test cases, reference solutions, drafts and earlier versions never leave the admin routes. Non-admin responses are allow-lists, and test data reaches them through one function that filters for public cases twice (database-design §2.11). `hiddenData.leak.test.js` plants markers and calls every endpoint as every kind of caller, checking responses and logs.
- **Audit.** Challenge events record who did what by id, never challenge text or test data (database-design §2.19).

### Submission access (Phase 7)

- **`/api/submissions`**: `authenticate` → `requireRole('STUDENT')` on the whole router; submitting and retrying also need `requireVerified`. Responses are `no-store`. The 400 KB body parser of `POST /` runs only after those checks and the rate limits.
- **Own records only.** No route takes a student id; another student's id answers like a missing one.
- **Source code** is returned only to its owner, in the detail view. Employers, administrators, public profiles and organization APIs have no path to it. It is never logged, put in Redis or quoted in an error.
- **Pinned versions.** Owning a submission allows reading that version's public content after it is replaced or archived; hidden tests, reference solutions and drafts stay with administrators.

### Permission matrix (summary)

| Capability | Student | Employer (org PENDING) | Recruiter (ACTIVE) | Owner (ACTIVE) | Admin |
|---|---|---|---|---|---|
| Change password, delete own account | ✓ | ✓ | ✓ | ✓ | change only |
| View and edit own profile, claims, visibility, public link | ✓ (sharing needs verified) | — | — | — | — |
| Search the skill list | ✓ | ✓ | ✓ | ✓ | ✓ |
| View a public profile with its link | anyone who has the link | | | | |
| Submit code | ✓ verified | — | — | — | — |
| Create organization | — | ✓ verified (if none) | — | — | — |
| Edit organization, members, invites | — | Owner: edit, view and remove members (below) | — | ✓ | review only |
| Discover, view, compare candidates | — | ✗ | ✓ | ✓ | ✗ (admins use admin views) |
| Shortlist & notes (edit a note: its author only) | — | ✗ | ✓ | ✓ (+ delete any note) | ✗ |
| Read published challenges | ✓ | ✓ | ✓ | ✓ | ✓ |
| Write, publish and archive challenges; read hidden tests and reference solutions | — | — | — | — | ✓ |
| List accounts, suspend and reactivate, read the audit log and operations | — | — | — | — | ✓ |
| Regrade (not built) | — | — | — | — | ✓ |
| View any source code | own only | ✗ | ✗ | ✗ | not built (would be audited) |

## 9. Rate limiting (Redis-backed `express-rate-limit`)

**Keys never contain a plain email address.** Emails are HMAC'd with `TOKEN_HMAC_SECRET` first.

| Endpoint | Limit | Key | If Redis is down | Status |
|---|---|---|---|---|
| `POST /auth/register` | 5 / hour | IP | reject (503) | implemented |
| `POST /auth/register` | 3 / hour | email | reject (503) | implemented |
| `POST /auth/login` | 30 / 15 min | IP | reject (503) | implemented |
| `POST /auth/login` | 5 / 15 min | IP + email | reject (503) | implemented |
| `POST /auth/forgot-password` | 10 / hour | IP | reject (503) | implemented |
| `POST /auth/forgot-password` | 3 / hour | email | reject (503) | implemented |
| `POST /auth/verify-email/resend` | 3 / hour | user | reject (503) | implemented |
| `POST /auth/change-password`, `DELETE /users/me` | 5 / 15 min | user | reject (503) | implemented |
| Emails delivered | 5 / hour | recipient address, hashed (worker) | job fails and retries | implemented |
| `GET /public/profile` | 60 / min | IP | **allow** (read-only; the token protects it) | implemented |
| `POST /submissions` + retry | 5 / min **and** 100 / 24 h | user (S6) | reject (503) | implemented |
| `GET /submissions*` | 240 / min | user | **allow** (own data; status polling) | implemented |
| `GET /challenges*` | 120 / min | user | **allow** (read-only) | implemented |
| `GET /candidates*`; shortlist and note reads | 120 / min | user | allow | implemented |
| Shortlist and note writes | 60 / min | user | reject (503) | implemented |
| `POST /organizations` + resubmit | 5 / hour | user | reject (503) | implemented |
| Organization invites | 20 / day | organization (from the verified membership) | reject (503) | implemented |
| `POST /invites/preview` | 30 / 15 min | IP | reject (503) | implemented |
| `POST /invites/accept` | 10 / 15 min | user | reject (503) | implemented |
| Admin: suspend, reactivate, recalculate | 30 / min | user | reject (503) | implemented |
| `GET /insights/me` | 120 / min | user | allow | implemented |
| `POST /insights/me/analysis` | 3 / hour **and** 6 / 24 h, refused and unchanged requests included | user | reject (503) | implemented |
| AI provider calls | 100 / UTC day (`AI_DAILY_CALL_LIMIT`), counted in MongoDB | whole platform | — | implemented |
| Everything else | 300 / min | user or IP | allow | not yet built |

Other admin routes, including challenge management and every admin read, have no limit of their own: they are reachable only by administrators (P6-14).

**Routes with no limit today** also include `GET /auth/csrf`, `GET /auth/me`, `verify-email`, `refresh`, `logout`, `reset-password`, student profile, claim and public-link changes, organization, member and invitation management (except creating an invitation), skill search and `DELETE /insights/me/analysis`. See open-decisions RL1–RL4.

**Why limits reject requests when Redis is down.** The library passes store errors to `next(err)` instead of throwing. The wrapper turns those into `503`, so taking Redis down can't switch brute-force protection off. A limit that's exceeded answers `429 RATE_LIMITED` with `Retry-After`.

## 10. Frontend session handling

All in **one HTTP client** (`frontend/src/services/http.js`) and **one state owner** (`AuthProvider`). Pages never touch tokens or cookies.

| Concern | Behavior |
|---|---|
| CSRF | Unsafe requests carry `X-CSRF-Token` from the `pw_csrf` cookie. If no token exists yet, `GET /auth/csrf` runs first. `CSRF_INVALID` → fetch a new token, retry **once** |
| Expired access token | `TOKEN_EXPIRED` → refresh, then replay the request **once**. Concurrent failures share one refresh (single flight) |
| Refresh across tabs | The Web Locks API (`proofwork-session-refresh`) serializes refreshes. A tab that waited for the lock skips its refresh if another tab refreshed < 5 s ago (`localStorage`). The server's grace window covers browsers without Web Locks |
| Session ended | A failed refresh, or `UNAUTHENTICATED` on an authenticated request → sign out with "Your session has ended". A **network error** during refresh does not sign the user out |
| Other tabs | Sign-in, sign-out, password change and deletion are announced on a `BroadcastChannel`; other tabs reload `/auth/me` |
| Route guards (user experience only; the server enforces everything) | `RequireAuth`: deliberate sign-out → `/login`; account deleted → `/`; expired or never signed in → `/login?next=…`. `RequireRole`: wrong role → own home. `GuestOnly`: signed-in users → a safe `?next` or their home. **This is the only post-login redirect**, so guards and pages can't race to different destinations |
| Open redirects | `?next` accepts only same-site paths (not `//host`, `/\host` or absolute URLs) |

## 11. Admin bootstrap (S7)

`npm run admin:create -- --email you@example.com [--name "Your Name"]`

- The password is read **without echo** from a terminal, or from stdin when piped. It's never taken as an argument, which would land in shell history.
- The password must pass the policy.
- Creates `role=ADMIN` with `emailVerifiedAt=now` and writes an `ADMIN_CREATED` audit entry.
- Refuses to create a duplicate.
- With `NODE_ENV=production`, it refuses to run unless `--i-know` is given.

No API path creates admins.

## 12. Secrets

| Secret | Holder | Notes |
|---|---|---|
| `JWT_ACCESS_SECRET`, `CSRF_SECRET`, `TOKEN_HMAC_SECRET` | API | each ≥ 32 characters and **all different** (checked at startup) |
| `JOB_PAYLOAD_KEY` | API **and** jobs worker | 32 bytes, base64. Must be identical in both |
| `MONGODB_URI` | API, jobs worker | |
| `MONGODB_URI_EXECUTION` (scoped user) | execution worker | Phase 8 |
| `REDIS_URL` | API, both worker roles | |
| `RESEND_API_KEY` | jobs worker only | Phase 15 |

Pagination cursors are signed with `TOKEN_HMAC_SECRET` under a per-list label, so they need no secret of their own (built in Phase 5).

Every service validates its environment with zod and refuses to start if anything required is missing or malformed. Error messages name the variable, never its value. `.env` files are git-ignored, and every app has a documented `.env.example` that includes commands to generate each secret.
