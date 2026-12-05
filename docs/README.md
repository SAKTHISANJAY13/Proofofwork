# ProofWork Documentation

ProofWork is a skill verification and talent discovery platform built on evidence. Students prove skills by solving coding challenges. The platform turns their evaluated submissions into skill evidence that can be traced back to its source. Employers then find candidates by what those candidates have demonstrated.

> **Status:** Phases 1–14 are done: architecture, repository foundation, authentication & authorization, student profiles with the skill taxonomy, organizations, challenge management, submissions with a recoverable queue, and sandboxed code execution with grading. Execution is approved for **local development only**. Evidence, the student dashboard (Phase 10) employer discovery (Phase 11) shortlisting with comparison (Phase 12) and administration with an operations snapshot (Phase 13) are built, as is AI skill guidance (Phase 14); next is Phase 15. See [open-decisions.md](open-decisions.md) for the decision log and the items still pending. Whether it can be released, and what blocks that, is in [release-readiness.md](release-readiness.md).

## Reading order

| # | Document | What it answers |
|---|---|---|
| 1 | [product-requirements.md](product-requirements.md) | What we build, for whom, MVP scope, user workflows |
| 2 | [architecture.md](architecture.md) | System shape, frontend, backend, worker, local vs production infrastructure, architecture decision records (ADRs) |
| 3 | [database-design.md](database-design.md) | Collections, fields, relationships, indexes, constraints, deletion |
| 4 | [api-contracts.md](api-contracts.md) | Every endpoint, request/response format, errors, authorization |
| 5 | [submission-lifecycle.md](submission-lifecycle.md) | Submit → store → queue → claim → evaluate, validation, recovery and retries; how a result reaches evidence |
| 6 | [evidence-rules.md](evidence-rules.md) | The deterministic evidence engine, rules v1, idempotency, traceability |
| 7 | [execution-security.md](execution-security.md) | The sandbox for untrusted C++ code, its limits, threats, what was verified and what wasn't |
| 8 | [auth-design.md](auth-design.md) | Authentication, sessions, CSRF, role and resource authorization |
| 9 | [testing-strategy.md](testing-strategy.md) | Test levels, tools, required scenarios |
| 10 | [deployment.md](deployment.md) | Local development stack, the zero-budget path, production requirements |
| 11 | [roadmap.md](roadmap.md) | Phased implementation plan with dependencies and exit criteria |
| 12 | [open-decisions.md](open-decisions.md) | Approved decisions (E/P/S/D/R/Q/P4–P8 IDs) and remaining questions |
| 13 | [backup-recovery.md](backup-recovery.md) | Backup and restore (proposed; what has and hasn't been tested), and what a Redis outage or loss does |

## Non-negotiable rules (summary)

1. Student code never runs in the API process. It runs only in the sandbox that the separate worker controls.
2. Hidden test inputs and expected outputs never reach anyone but an administrator.
3. What was submitted is never changed or deleted (except with the account), and evaluations are only ever added.
4. Evidence is a pure, versioned function of stored evaluations. It is always recalculated from them and never built up with running counters.
5. Infrastructure failures (`INTERNAL_ERROR`) never count against a student.
6. Every protected operation is authorized on the backend, both by role and by resource.
7. No secrets in source control. No paid service is required for local development.
