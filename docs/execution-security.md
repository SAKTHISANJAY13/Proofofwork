# Execution Security — Running Untrusted C++

Student code is hostile until proven otherwise. This document defines how ProofWork compiles and runs it, what we defend against, and what must be true before code execution is exposed to the public.

## 1. Trust boundaries

```text
┌──────────────── Worker host (dev: your Mac / prod: dedicated Linux VM) ─────────────────┐
│  Execution worker (Node, trusted)                                                        │
│   - holds: scoped Mongo user, Redis creds, Docker API access (≈ root on this host)       │
│   - never: JWT secret, email key, admin creds                                            │
│        │ Docker Engine API (no shell strings)                                            │
│        ▼                                                                                 │
│  ┌──────── Sandbox container (UNTRUSTED) ────────┐                                       │
│  │ runner (trusted binary) → g++ → ./main        │  no network · no secrets · no mounts  │
│  │ sees: source code, one test input at a time   │  never sees expected outputs          │
│  └───────────────────────────────────────────────┘                                       │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

The API server never compiles or runs student code. It never talks to Docker, and has no Docker client dependency.

## 2. Sandbox design

### 2.1 Image (`worker/sandbox/Dockerfile`)

- Base: `debian:bookworm-slim` **pinned by digest**, plus the `g++` package pinned to a version. Rebuilt monthly for security patches, with the new digest recorded in `.env` as `SANDBOX_IMAGE`.
- A non-root user `sandbox` (uid/gid 10001). No sudo, no setuid binaries (they're removed at build time with `find / -perm -4000 -delete`).
- Contains only: g++/libstdc++, coreutils and the `runner` binary.
- No secrets, no SSH keys, no package-manager caches.
- Image digest is recorded on every evaluation (`infra.imageDigest`).

### 2.2 Container settings (one fresh container per submission)

| Setting | Value | Defends against |
|---|---|---|
| Network | `NetworkMode: none` | exfiltration, attacks on internal services, crypto-mining pools |
| User | `10001:10001` | root-only kernel paths, file ownership tricks |
| Capabilities | `CapDrop: ALL` | privileged syscalls |
| `no-new-privileges` | on | setuid escalation |
| Seccomp | Docker default profile (MVP) → custom stricter profile before launch (denies `ptrace`, `keyctl`, `bpf`, `userfaultfd`, `perf_event_open`, `mount`, `unshare`, `clone3` namespace flags, …) | kernel attack surface |
| Root filesystem | `ReadonlyRootfs: true` | persistence, tampering with the runner |
| Writable dirs | tmpfs `/sandbox/work` (64 MB, `nosuid,nodev`, exec allowed for the binary), tmpfs `/tmp` (16 MB, `noexec`) | disk exhaustion, host writes |
| Bind mounts | **none**. Source and test inputs are streamed through `docker exec` stdin | host filesystem exposure; also avoids macOS file-sharing quirks |
| Docker socket | **never mounted** | trivial host takeover |
| Memory | `Memory = MemorySwap = 512 MB` (no swap) | memory exhaustion |
| CPU | `NanoCpus = 1 CPU`, `CpusetCpus` = dedicated slot | CPU starvation of other jobs |
| PIDs | `PidsLimit: 64` | fork bombs |
| Ulimits | `nofile=64`, `core=0` | fd exhaustion, core dumps |
| Env | empty (explicit `Env: []`) | secret leakage |
| Privileged / devices / IPC host / PID host | never | everything |
| Runtime | `SANDBOX_RUNTIME`: `runc` (dev) / **`runsc` gVisor (prod, required)** | kernel exploits (see §5) |
| Labels | `proofwork.sandbox=1`, `proofwork.submission=<id>` | orphan cleanup |
| Lifetime | removed in `finally`; sweeper removes anything older than 2× the max wall time | leaked containers |

### 2.3 Execution steps

1. `create` + `start` the container. The command is `runner idle`, a sleep loop as PID 1 with a hard self-kill at 90 s.
2. `exec runner put /sandbox/work/main.cpp`. The source is streamed in on stdin (≤ 64 KB).
3. `exec runner compile`, which runs `g++ -std=c++17 -O2 -pipe -o /sandbox/work/main /sandbox/work/main.cpp`.
   - Limits: 10 s wall, 512 MB (container cap), compile output capped at 16 KB.
   - Paths are removed from the output before it is stored.
4. For each test of the submission's pinned version, **PUBLIC first, then HIDDEN** (each in the version's order): `exec runner run --cpu-ms <TL> --wall-ms <2·TL+1000> --mem-mb <ML> --out-max <cap>`, with the test input on stdin.
   - The runner forks the child and, **before `exec` of `./main`**, applies:
     - `RLIMIT_CPU`, `RLIMIT_AS = ML + 64 MB`, `RLIMIT_STACK = ML`
     - `RLIMIT_FSIZE = 16 MB`, `RLIMIT_CORE = 0`
     - `prctl(PR_SET_DUMPABLE, 0)` on the runner itself
   - It enforces the wall timeout with `SIGKILL` and collects `wait4` rusage (CPU time, max RSS).
   - The child's stdout goes straight to the exec stdout. Its stderr goes to a capped file that is thrown away.
   - The runner's own JSON report `{exitCode, signal, cpuMs, wallMs, maxRssKb, timedOut}` goes to the exec stderr.
5. The worker reads stdout up to the output cap (8 MB). If the cap is exceeded, it kills the exec and records `OUTPUT_LIMIT` (judged as WA).
6. The worker also applies its **own** wall timer around each exec and around the whole submission (60 s). This does not depend on the runner.
7. `kill` + `remove` the container.

**Why the order "public first, then hidden" is a security requirement:** within one container, a program could save a hidden input to `/tmp` and print it during a later test. Public-test stdout is shown to the student. Running all public tests before any hidden test means nothing from a hidden test can ever reach visible output.

### 2.4 Judging (worker side, outside the sandbox)

- Expected outputs are loaded only in the worker process and never sent into the container.
- **Comparison (D5):** split into lines, strip trailing whitespace from each line, drop trailing empty lines, then compare for an exact match.
- **The runner report is treated as untrusted input.** It is validated with zod and checked against limits.
  - A forged report can at most under-report time or memory. Those are still limited by the worker's external wall timer and the container's cgroup.
  - A missing or malformed report is judged `RUNTIME_ERROR`, flagged as an anomaly, and alerts an admin if it repeats.
  - Correctness (ACCEPTED vs WA) always comes from comparing stdout in the worker, so it can't be forged.

## 3. Default limits

**Proposed, pending approval R3.** Phase 6 already stores and validates each version's `timeLimitMs` (100–5000 ms) and `memoryLimitMb` (16–512 MB); R3 confirms them before they are enforced.

| Limit | Default | Scope |
|---|---|---|
| Source size | 64 KB | API + worker |
| Compile wall time | 10 s | per submission |
| Run CPU time | challenge `timeLimitMs` (default 1000 ms, max 5000 ms) | per test |
| Run wall time | 2 × CPU limit + 1000 ms | per test |
| Run memory | challenge `memoryLimitMb` (default 256, max 512) | per test |
| Container memory | 512 MB, no swap | per container |
| PIDs | 64 | per container |
| stdout cap | 8 MB | per test |
| stderr | 64 KB, discarded | per test |
| Writable disk | 64 MB + 16 MB tmpfs | per container |
| Total wall time | 60 s | per submission |
| Tests per version | ≤ 50 (≤ 10 public, ≤ 16 KB per public field); input and output ≤ 1 MB each; ≤ 20 MB of input | per challenge version (enforced since Phase 6) |
| Concurrency | `EXECUTION_CONCURRENCY` (dev 1; prod = cores − 1, pinned with cpuset) | per host |
| Submission rate | 5/min, 100/day per student (S6) | API |

Time limits must be **recalibrated under gVisor**, which is slower for syscall-heavy code and for compilation. The challenge validation step (`POST /admin/challenges/:id/validate`, Phase 8) records the reference solution's time on the target runtime and sets the version's `validatedAt`. Publishing warns if that time exceeds 50 % of the limit.

**Phase 8 must validate what Phase 6 published (P6-1).** No reference solution has been run by the platform. The sample and demo solutions were compiled and checked by hand with **Apple clang** on macOS, not GNU `g++`, and their time limits aren't calibrated. Before real submissions are judged, compile every published version's reference solution with the sandbox's `g++`, run it against that version's tests, and calibrate the limits.

## 4. Threat model

| # | Threat | Example | Mitigations | Residual risk |
|---|---|---|---|---|
| T1 | Kernel / container escape | runc CVEs (e.g. CVE-2019-5736, CVE-2024-21626), kernel privilege escalation | non-root, cap-drop, no-new-privs, seccomp, read-only rootfs, **gVisor in prod**, dedicated VM, patched kernel | Low with gVisor; **material on runc**. This is why public launch requires gVisor |
| T2 | Fork bomb | `while(1) fork();` | `PidsLimit 64`, wall timeout | none significant |
| T3 | Memory exhaustion | `vector<int>(1e10)` | RLIMIT_AS, cgroup memory, no swap | none |
| T4 | CPU exhaustion / infinite loop | `for(;;);` | RLIMIT_CPU, runner wall kill, worker wall kill, 1 CPU, cpuset | none |
| T5 | Disk / output flood | print forever, write huge files | stdout cap, RLIMIT_FSIZE, tmpfs size limits | none |
| T6 | Network access | `socket()` to an internal service, exfiltration | `network none` (no interface besides `lo`) | none |
| T7 | Reading expected answers | open files looking for outputs | expected outputs never in the container | none |
| T8 | Leaking hidden inputs | save the input, print it in visible output | hidden tests run after all public tests; hidden stdout never shown; only counts and a verdict returned | Bit-by-bit probing with verdict oracles is possible but limited by the rate limit (100/day). Accepted |
| T9 | Secret theft | read env vars, `/proc/1/environ`, mounted credentials | empty env, no mounts, no credentials in the image, worker secrets live outside the container | none |
| T10 | Cross-submission interference | read another student's code | fresh container per submission, no shared volumes | none |
| T11 | Tampering with the runner or report | ptrace the runner, overwrite the binary | read-only rootfs, `PR_SET_DUMPABLE 0`, seccomp denies ptrace (prod profile), report validated as untrusted, correctness decided outside the container | under-reported time/memory, limited by external limits |
| T12 | Compile-time abuse | `#include </dev/zero>`, template bombs, including system files to print them in errors | compile wall time + memory, output cap, the image contains nothing secret | an included file's contents can appear in errors, but they're only public image files |
| T13 | Worker compromise through parsing | huge or binary output, malformed JSON | streaming caps, bytes-only handling, zod validation, Docker API instead of shell commands | low |
| T14 | Queue poisoning | inject a job into Redis | Redis not reachable from outside, requires a password (TLS in prod), payload carries only IDs and the worker re-reads MongoDB | low |
| T15 | Submission DoS | flood submissions | rate limits, source size limit, queue depth alert, bounded concurrency | moderate under a distributed attack. Mitigated in prod by verified-email gating + rate limits |
| T16 | Lateral movement from the worker host | attacker escapes to the VM | VM runs only the worker; scoped DB user (read challenges/tests/submissions, insert evaluations, update submission state); no inbound ports; outbound allowed only to MongoDB and Redis | an escape could read hidden tests and submissions. **Hidden tests are not treated as high-value secrets** |
| T17 | Image supply chain | malicious base image | pinned digest, minimal packages, monthly rebuild + scan (e.g. `trivy`) | low |
| T18 | Leftover containers | the worker crashes mid-run | labels + sweeper + self-kill timer in PID 1 | none |

## 5. Why Docker alone is not enough

- Containers **share the host kernel**. Every syscall the sandbox makes reaches the real kernel, and the default seccomp profile still allows around 300 syscalls. A single kernel or runc vulnerability can turn untrusted code into host root.
- The Docker daemon runs as root. Anything that controls it (here, the execution worker) is effectively root on that host.
- **gVisor (`runsc`)** places a user-space kernel (the Sentry) between the sandbox and the host kernel. That shrinks the host-kernel attack surface dramatically. The costs: slower syscalls, slower compiles, and Linux only.
- Stronger options for later: Firecracker microVMs (a separate kernel per sandbox) or a managed sandbox service. These come with more operational work. Revisit if usage grows or the threat profile changes.

## 6. Development vs. production

| Aspect | Local dev (macOS, ₹0) | Production |
|---|---|---|
| Docker | Docker Desktop (free for personal use) or Colima | Docker Engine on a dedicated Linux VM |
| Runtime | `runc` + every other control in §2.2 | **`runsc` required** |
| Seccomp | Docker default | custom profile (§2.2) |
| Who submits | you, locally | the public, only after the checklist below |
| Evaluator installed (Phase 8) | yes | not until the checklist passes |

Running untrusted code locally carries a risk to your own machine. Docker Desktop/Colima runs containers inside a Linux VM, which adds a layer of separation from macOS. In development, only you (and the attack test suite) submit code.

## 7. Production launch checklist for code execution

All of these must be true before an execution worker runs in any environment reachable from the internet:

- [ ] Dedicated Linux VM (cgroup v2, automatic security updates) that runs **only** the execution worker
- [ ] gVisor installed and `SANDBOX_RUNTIME=runsc`; the attack suite passes under `runsc`
- [ ] Custom seccomp profile applied and tested
- [ ] No inbound ports except SSH (key-only, IP-restricted); egress firewall allows only MongoDB and Redis endpoints
- [ ] Scoped MongoDB user for the execution worker; TLS to MongoDB and Redis
- [ ] Sandbox image pinned by digest, scanned, no high or critical CVEs
- [ ] Every published challenge version validated with the sandbox's GNU `g++`, and time limits recalibrated under `runsc`
- [ ] Monitoring: queue depth, INTERNAL_ERROR rate, container count, host CPU/memory, plus alerts
- [ ] Logs contain no source code or test data
- [ ] Runbook: how to drain the queue, stop the execution worker (submissions then wait), rotate credentials and rebuild the VM
- [ ] Verified-email gating and rate limits confirmed in production config

## 8. Security tests (see testing-strategy.md)

A corpus in `worker/test/attacks/*.cpp`. Each program has an expected verdict, and none of them may be able to affect the host:

fork bomb · infinite loop · memory hog · stack overflow · output flood · large file write · network connect · read `/etc/shadow` · read env/`/proc/1/environ` · write outside tmpfs · `ptrace` the runner · `#include </dev/zero>` · template bomb · sleep beyond the wall time · close stdout early · binary garbage output · attempts to keep running after the main process exits (via `fork` + `setsid`).
