# Product Requirements — ProofWork

## 1. Problem

Hiring relies on resumes, self-declared skills, certificates and interviews. None of these reliably shows what a candidate can actually do. Students cannot prove a claim like "I know DSA in C++", and recruiters cannot tell real proficiency apart from keyword-stuffing.

## 2. Product statement

**Don't just claim a skill. Prove it.**

Students solve practical coding challenges. Every evaluated submission becomes **assessment evidence**. A skill becomes **demonstrated** only when explicit, published, versioned rules are satisfied. Employers search and compare candidates by that evidence, and can always see *why* a skill has its status.

## 3. Users

| Role | Goal | Primary value |
|---|---|---|
| Student | Show real ability beyond the resume | An evidence-backed, shareable skill profile |
| Employer (Owner / Recruiter) | Find candidates who can actually do the work | Filtering by evidence, inspecting it, comparing, shortlisting |
| Admin | Keep the platform trustworthy | Challenge and test management, organization approval, evaluation monitoring |

## 4. Goals and non-goals

**Goals (MVP)**
- A complete student loop: register → profile → claim skills → solve challenges → see evidence.
- A complete employer loop: register → create organization → get approved → discover → inspect → compare → shortlist.
- Evidence that can be explained: every status traces back to specific submissions and evaluations.
- Secure, isolated execution of untrusted C++.

**Non-goals (MVP)**
- Proficiency levels such as "Expert" or "Advanced". There is no validated model for them.
- ML- or AI-based skill scoring.
- Proctoring or plagiarism detection. Evidence is labeled **unproctored** (E9).
- Job postings, messaging, applicant tracking.
- Languages other than C++17.

## 5. MVP scope

### In scope

| Area | Features |
|---|---|
| Auth | Register (student / employer), login, logout, refresh, email verification, forgot/reset password, change password, delete account |
| Student profile | Name, headline, bio, one education entry (institution, degree, field of study, graduation year), GitHub/LinkedIn/portfolio links, optional city/country location, initials avatar, completion checklist, discoverability opt-in (off by default), revocable public share link |
| Skills | Searchable platform taxonomy with category and type filters; claim and remove up to 30 skills; claims are shown as self-reported; claim-only skills are labeled "not yet assessable"; retired skills stay on existing claims |
| Challenges | Explorer with title search and difficulty and skill filters (solved/attempted state once submissions are evaluated); detail page with statement, input and output formats, constraints, examples, limits and language. Archived challenges are closed |
| Editor | A plain code editor (Monaco may come later), C++17 only, submit button, status polling with increasing delay; the result view arrives with execution |
| Submissions | History list and detail; never changed after creation; verdict, tests passed/total, score, time, memory; compile errors shown |
| Evidence | Dashboard grouping skills into Claimed / Assessed / Partially Demonstrated / Demonstrated; skill detail page with rule explanation, contributing challenges and status history (history is not built yet) |
| Organizations | Create (starts `PENDING`, reviewed by an admin), edit, resubmit after rejection; members (Owner/Recruiter), role changes, removal, leaving; single-use email invitations (7 days); one organization per employer account (D1); always at least one owner |
| Discovery | Server-side filtered and paginated candidate search; available only to members of `ACTIVE` organizations with verified email |
| Candidate view | Profile, education, claimed skills, evidence summary per skill, best result per challenge; no source code, no email |
| Compare | Up to 4 candidates side by side (D3) |
| Skill guidance (Phase 14) | For students only: what their results show, challenges suggested by fixed rules, and an optional, opt-in AI explanation. Advisory: it changes no status or result, scores and ranks nothing, and is not a chatbot |
| Shortlist | Save/unsave per organization; private notes per organization |
| Admin | Admin accounts created by command-line script only (S7); approve, reject, suspend and reactivate organizations; suspend and reactivate users; view skills; challenge authoring with public and hidden test cases, versions, publish and archive; operations snapshot; audit log; basic counts. Later: skill editing, retroactive re-tag, regrade, requeue |
| Content | 20 original C++ challenges (see the coverage matrix in [evidence-rules.md](evidence-rules.md#9-mvp-skill-taxonomy-and-challenge-coverage)) |

### Future enhancements

More languages · a "Run on examples" button (D4) · server-pushed (SSE/WebSocket) status updates (D8) · picture upload (D7) · plagiarism and similarity detection · optional proctored assessments · OAuth login · more than one organization per account · job postings and messaging · admin analytics · large test files in object storage · a curated institution list · student-controlled sharing of accepted source code.

## 6. Workflows

### 6.1 Student

1. **Register.** Email, password, full name, role `STUDENT`.
   - The page always answers "Check your email" and doesn't sign the student in (Q1).
   - A new account is created with `emailVerifiedAt = null`, and a verification email is queued (printed in the worker terminal in development).
   - If the email already has an account, that inbox gets a neutral "you already have an account" email instead.
2. **Verify email.** Clicking the link sets `emailVerifiedAt`. The student then signs in. Unverified students can sign in, browse challenges and edit their profile (they see a reminder banner with "Resend"), but **cannot submit code** (S3).
3. **Set up the profile** (no step-by-step wizard; P4-10). The student home shows a completion checklist, each item worth 20 %: headline; education (institution, degree and graduation year); bio of at least 50 characters; one link; three claimed skills. It measures how complete the profile is, never skill.
   - Edit basic info, education and links, each saved on its own. Location is optional and limited to city/country.
   - Search the skill list and claim skills (up to 30). Every claim is labeled **Claimed** and self-reported.
   - Choose whether verified employers may discover the profile. The default is **off** (P1), and turning it on needs a verified email.
4. **Explore challenges.** Search by title; filter by difficulty and by skills (a challenge must have all the chosen ones). An Attempted/Solved badge arrives with evaluation.
5. **Open a challenge.** Read the statement, input/output format, constraints, public examples, time and memory limits and supported language. Previous attempts are listed under Submissions, filtered to the challenge.
6. **Write and submit.** Code editor → Submit. The API checks the request, rate limits (5/min, 100/day; S6), stores an unchangeable submission and returns `202` with its ID.
7. **Track status.** The UI polls with increasing delays: `Queued → Processing → result`. Until execution exists (Phase 8), submissions stay queued and the page says so.
8. **See the result.**
   - Verdict, tests passed/total, score, max time and memory.
   - Public tests: per-test details. Hidden tests: only the count passed and the overall verdict (S5).
   - Compile errors: the compiler output, shortened.
   - `INTERNAL_ERROR`: "We couldn't grade this. It doesn't count against you." The student gets a Retry button.
9. **Evidence updates.** Within seconds, the evidence dashboard shows the new status for each affected skill.
10. **Inspect a skill.**
    - Status, plus the rule in plain language, e.g. "Demonstrated requires ≥3 unique challenges passed, including ≥1 Medium or Hard."
    - Progress against that rule.
    - Contributing challenges, each linking to its submission.
    - Difficulty breakdown, last-assessed date and any stale label (E5).
    - Status history.
11. **Share.** Optionally create a public profile link (verified email required), separate from employer discoverability.
    - The link is shown **once** to copy; the platform keeps only a fingerprint of it.
    - It shows name, headline, bio, education, location (if given), links and claimed skills marked self-reported. Never the email.
    - The student can replace or revoke it at any time. Anyone with a working link can view it without signing in.
12. **Account.** Change password, change visibility, delete account (P5).

### 6.2 Employer

1. **Register.** Role `EMPLOYER`; verify email.
2. **Create organization** (verified email). Name, optional website and description. It starts as `PENDING` and the creator becomes `OWNER`. The page shows that it's waiting for review; discovery is locked (P3).
3. **Admin reviews.** Approval makes it `ACTIVE`; rejection shows a reason, and the owner edits and sends it again (P5-1). Owners are emailed either way. After approval the name and website are locked (P5-4).
4. **Invite colleagues** (once approved). The owner sends an email invitation with a role. The invitee registers or signs in as an employer with that address, accepts, and becomes a member (D2). An employer already in an organization cannot accept another invitation (D1). Owners can change roles, remove members and cancel invitations.
   - An admin can suspend an organization: it becomes read-only, though owners can still remove members and cancel invitations.
   - The only owner can't leave. Deleting the only member's account deletes the organization (P5-7).
5. **Discover candidates.**
   - Built: filters by skills (1–5) and minimum evidence status; ordered by passes on the first chosen skill.
   - Later (deferred, P11-1): college, degree, graduation-year range, minimum unique challenges passed, difficulty passed, assessed within N days; sorting by most demonstrated skills, most recently assessed or most unique passes.
   - Results are paginated server-side.
6. **Inspect a candidate.**
   - Profile and education (location only if the student provided it); claimed and evidenced skills.
   - Per-skill evidence: status, rule explanation, contributing challenges with difficulty and best result.
   - The **unproctored** disclaimer (E9).
   - Never shown: email, source code, hidden tests, or a list of individual failed submissions (P2, P4, P6).
7. **Compare.** Select 2 to 4 shortlisted candidates and see a side-by-side matrix: skill × status, unique passes by difficulty, recency. There is no single combined score or ranking; claims are labelled as unverified and missing evidence is never shown as failure.
8. **Shortlist.** Save a candidate to the organization's shortlist and add private notes. All organization members see the shortlist and notes; nobody outside the organization does, and the student isn't told. A candidate who stops being discoverable shows only as "No longer available".
9. **Lost access.** If the organization is suspended or the member removed, discovery and shortlist access stop immediately.

### 6.3 Admin

1. **Account.** Created by `npm run admin:create` (S7). Logs in like any user and gets admin-only routes.
2. **Organization queue.** Review `PENDING` organizations (oldest first): approve, or reject with a reason. Suspend (with a reason) or reactivate approved ones. Each decision is recorded. Admins never manage an organization's members.
3. **Skill taxonomy.** Read only in the admin pages (P13-2): every skill, retired ones included, with how much refers to it. Changes are made in the seed file and loaded with `npm run seed:skills`; retiring is `INACTIVE`, never deletion.
4. **Challenge authoring.**
   1. Create a draft: title, difficulty, topics (Data Structures & Algorithms is added automatically), text, limits and an optional reference solution.
   2. Add public test cases (shown as examples) and hidden ones; order them.
   3. Publish once the checklist passes. From Phase 8 the reference solution is also checked; until then versions show as *not validated* (P6-1).
5. **Challenge maintenance.**
   - **Change anything published** by starting a new version, editing it and publishing it. Students keep seeing the current version until then, and earlier versions are kept unchanged. The address and difficulty can't change (P6-7).
   - **Archive.** One way. Students can no longer open it; existing evidence is kept (E7). Only a never-published challenge can be deleted.
   - **Retag retroactively and regrade** (E6): not built (P13-4).
6. **Operations.** A snapshot of the database and Redis, workers and their sandbox state, submissions waiting or ungradable, queue counts and evidence waiting. Not monitoring. Requeue and an evaluation list are not built (P13-4).
7. **Users.** Search by name or email, filter by role and status. Suspend a student or employer with a reason, or reactivate; it takes effect on their next request. Administrators can't be suspended.
8. **Audit log.** Read who did what, when. Nothing can be edited there.
9. **Rules backfill.** After a new evidence rules version ships, request a recalculation for all students; the worker does it in batches and the page shows progress.

## 7. Success criteria for the MVP

- A new student can register, solve a challenge and see updated evidence in under 5 minutes, end to end, locally.
- Every evidence status on screen can be explained by its contributing evaluations.
- Hidden tests cannot be obtained through any API response (verified by automated tests).
- The sandbox security test suite passes (see [testing-strategy.md](testing-strategy.md)).
- Candidate search returns the first page in under 300 ms on 10k candidates with indexes.

## 8. MVP pages

**Public:**
- Landing, Login, Register, Verify email, Forgot password, Reset password.
- Public profile (`/p`, opened with a share link).
- Invitation (`/invite`, opened from the email).

**Student:**
- Student workspace (the dashboard), Profile (view and edit sections, skills and visibility on one page).
- Challenge explorer, Challenge detail with the code editor, the version a submission was sent for.
- Submission history, Submission detail.
- Evidence by status (on the workspace), Skill evidence detail.
- Settings.

**Employer:**
- Overview (creation, or review status), Organization details, Members and invitations.
- Discovery, Candidate profile, Candidate skill evidence, Compare.
- Saved candidates, Settings.

**Admin:**
- Dashboard (counts and health), Users, Organizations, Skills (read only), Evidence, Operations, Audit log.
- Challenges (list, create, overview with publishing and test cases, draft editor, test case editor, versions).
