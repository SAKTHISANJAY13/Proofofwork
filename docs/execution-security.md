# Execution Security — Running Untrusted C++

Student code is hostile until proven otherwise. This document describes how ProofWork compiles and runs it (built in Phase 8), what was verified, what wasn't, and what must be true before code execution is exposed to anyone but the developer.

**Code execution is approved for local development only.** It is not a production security boundary: no dedicated machine, no independent review. The worker refuses to configure the sandbox when `NODE_ENV=production`.

## 1. Trust boundaries

```text
┌──────────────────────────── Developer's Mac (trusted) ─────────────────────────────┐
│  API            never compiles, runs or talks to Docker                             │
│  Worker         claims, loads source and tests, judges; speaks the Docker Engine    │
│                 API over one Unix socket; holds MongoDB access and hidden tests     │
│      │ node:http over ~/.lima/proofwork-sandbox/sock/docker.sock                    │
│      ▼                                                                              │
│  ┌──── Lima VM "proofwork-sandbox" (no host folders, no way out) ───────────────┐  │
│  │  Docker 26 · gVisor (runsc) is the default runtime                            │  │
│  │  ┌──── one container per compile and per test (UNTRUSTED) ───────────────┐   │  │
│  │  │ runner (trusted, PID 1) → g++  or  ./prog                             │   │  │
│  │  │ gets: source, or the binary and one test input, on stdin              │   │  │
│  │  │ never gets: expected outputs, credentials, project files, a network   │   │  │
│  │  └───────────────────────────────────────────────────────────────────────┘   │  │
│  └──────────────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

Only `worker/src/sandbox/` talks to Docker. `noExecution.test.js` checks that no runtime code anywhere starts a process or evaluates code, that no other module opens a socket, and that the API imports nothing of the worker.

**Why a separate VM (P8-1).** The default Colima VM mounts the home directory writable, so an escape there would reach `.env` files, SSH keys and this repository. The sandbox VM mounts nothing.

## 2. The sandbox

### 2.1 VM (`worker/sandbox/vm.yaml`)

| Setting | Value |
|---|---|
| Machine | Lima ≥ 2.3, `vz`, arm64, 2 vCPU, 2 GiB, 12 GiB, no swap |
| Image | Debian 13 cloud image `20261103-2651`, pinned by sha512 |
| Packages | Debian snapshot `20261123T000000Z` only: Docker 26.1.5, containerd 1.7.24, nftables, and `rsync` `3.5.0+ds1-0+deb13u2` (which Lima needs) |
| gVisor | `runsc` release `20261123.2`, pinned by sha256, `--network=none` |
| Automatic updates | none: `apt-daily.timer`, `apt-daily-upgrade.timer` and `unattended-upgrades.service` are masked at first boot. Patching means moving the snapshot date and recreating the VM |
| Host access | `mounts: []`: no folder of the Mac is shared, and the VM has no folder-sharing device. It has its own virtual disk and a read-only disk Lima generates for each VM (boot scripts, settings, Lima’s guest agent, one SSH public key; no private key and no host path in the settings). `networkOpts.hostLoopback: false`; no SSH agent, and none of your own SSH keys |
| Network | after set-up, nftables drops everything the VM starts (loopback, replies and DHCP excepted) |
| Forwarding | only the Docker socket to the host; every guest port is ignored |
| Docker | `default-runtime: runsc`, `log-driver: none`, no bridge network, no iptables, label `io.proofwork.sandbox-vm=1` |

Lima's own package installation is switched off (`skipDefaultDependencyResolution`); a `dependency` step installs `rsync` from the snapshot before anything else, and set-up stops if that step failed.

### 2.2 Image (`worker/sandbox/Dockerfile`)

- `debian:trixie-slim` pinned by digest; `g++-14` 14.2.0-19 (GNU g++) and static libraries from the same snapshot the base image was built from.
- The runner (`worker/sandbox/runner.c`), compiled in the image build.
- User `10001`; setuid and setgid bits removed; nothing from the project.
- Built on the ordinary Docker (which has network access) and copied into the VM with `docker save | docker load`. The worker accepts only the exact image id in `SANDBOX_IMAGE`; the id and the compiler are recorded on every evaluation and validation.

### 2.3 Every container

| Setting | Value | Defends against |
|---|---|---|
| Runtime | `runsc` | kernel attack surface |
| Network | `NetworkMode: none`, `NetworkDisabled` | exfiltration, attacks on services |
| User | `10001:10001` | root-only paths |
| Capabilities | `CapDrop: ALL` | privileged calls |
| `no-new-privileges` | on | setuid escalation |
| Root filesystem | read-only | persistence, tampering |
| Writable | tmpfs `/work` (compile 128 MiB, test 32 MiB, `nosuid,nodev`); `/tmp` mounted read-only | disk exhaustion |
| Mounts, devices, Docker socket | none | host access |
| IPC / cgroup namespaces | `none` / private; PID namespace private | interference |
| CPU / memory / swap | 1 CPU; memory limit + 256 MiB; no swap | exhaustion |
| PIDs (host side) | 256 (gVisor's own threads count here) | runaway sandbox |
| Core dumps | ulimit 0 | data on disk |
| Environment | `Env: []`; the runner starts programs with its own | secrets |
| Logging | `none` | output on disk |
| Name and labels | random name; `io.proofwork.sandbox`, `io.proofwork.deadline` | cleanup; nothing from a submission is in a name or argument |

Docker's default seccomp profile is applied inside gVisor (`--oci-seccomp`, on by default). A custom profile is not used; the runner adds its own filter (below).

### 2.4 The runner

PID 1 of every container. It reads one job from stdin (a header line, then the source, or the binary and the input), starts one program with limits, and reports on stderr.

- **Limits on the program:** CPU (`RLIMIT_CPU` as a backstop, and the runner's own measurement), wall time, memory (sampled every 10 ms and peak RSS), processes (`RLIMIT_NPROC`), file size 16 MiB, 64 open files, no core dumps, stack up to the memory limit.
- **Protecting itself.** Unlike Linux, **gVisor lets a process kill or stop PID 1 of its container** (found in testing). So everything the runner starts gets a seccomp filter, inherited and impossible to remove, that refuses every route found to signal or change process 1: `kill`, `tkill`, `tgkill`, signal queueing, `prlimit`, scheduling and priority calls, file-signal ownership, `ptrace`, `process_vm_*`, pidfd calls, `clone3`, and `clone` with `CLONE_PARENT`, `CLONE_PTRACE` or a signal other than `SIGCHLD`. The runner is also non-dumpable, so its memory and files can't be opened.
- **The report** carries a random secret that only the runner receives; a program's error output goes to `/dev/null`. The worker validates the report and accepts no other fields.
- **Compile stalls.** Including a terminal device (`#include "/dev/ptmx"`) makes the compiler wait for ever. When the runner stops a compile for wall time, it checks whether a process holds such a device; if so the result is the code's (`COMPILATION_ERROR`), otherwise the platform's. gVisor ignores Docker's masked paths, so the device can't be removed.

### 2.5 Lifecycle and cleanup

`create → attach → start → write the job → read bounded output → wait → inspect → force remove`. Removal is in `finally`: success, failure, abort and shutdown. A container that outlives its wall limit plus 20 s is removed and reported as a platform failure. Containers left by a killed worker are removed by a sweep (at start and every minute) once their deadline label has passed; containers without the label are never touched. **One container runs at a time per worker process**, so run exactly one execution worker (P8-9).

The worker waits up to 5 s for a stopped evaluation to remove its container before exiting.

### 2.6 Judging (worker, outside the sandbox)

- Expected outputs are read only by the worker and never sent to the VM.
- **Comparison `v1` (D5):** split into lines at LF; remove spaces, tabs, CR, VT and FF at the end of each line; drop empty lines at the end; compare bytes. Everything else counts.
- **Correctness can't be forged:** `ACCEPTED` comes only from comparing the output in the worker.
- **Compiler messages** keep only what is said about `main.cpp`, with container paths replaced, at most 16 KiB. Source can make g++ quote other files; those lines are dropped.
- A program's error output is never kept. Output previews (2 KiB) are kept for public tests only. How a program crashed (signal, exit code) is kept only if the first failing test is public: the program chooses its exit code, which on a hidden test could carry data out. For the same reason students see time and memory from public tests only.

### 2.7 Memory verdicts (P8-9)

A program that allocates very fast with many threads or processes can get its container killed by the VM's kernel before the runner measures it, and Docker's out-of-memory flag is then often missing. So each container has 256 MiB above the limit. If one still dies without a report, killed (exit 137), the step runs once more: a measured excess, or the same death followed by a passing health check, is the memory verdict. Anything else is a platform failure. Accepted risk: two outside kills of the same step would be reported as memory.

## 3. Limits (P8-4, P8-9, P8-10)

| | Compile | Each test |
|---|---|---|
| CPU time | 10 s | the version's `timeLimitMs` (100–5000, default 1000) |
| Wall time | 30 s | 2 × time limit + 1 s |
| Memory (judged) | 512 MiB | the version's `memoryLimitMb` (16–512, default 256) |
| Container memory, no swap | 768 MiB | limit + 256 MiB |
| CPUs | 1 | 1 |
| Processes and threads | 64 | 32 |
| Writable space | 128 MiB | 32 MiB |
| Output | binary ≤ 16 MiB | stdout ≤ 4 MiB; stderr discarded |
| Stack | 64 MiB | the smaller of the memory limit and 128 MiB |

Per submission: source ≤ 64 KiB; ≤ 50 tests; 60 s of program run time in total (remaining tests fail as too slow); 5 minutes for the whole evaluation (platform failure). One evaluation at a time.

## 4. Threat model

| # | Threat | Mitigations | Residual risk |
|---|---|---|---|
| T1 | Kernel / container escape | gVisor, non-root, no capabilities, no-new-privileges, read-only root, dedicated VM with no host folders and no outbound network | gVisor, hypervisor and Docker bugs. Not acceptable for the public without §8 |
| T2 | Fork or thread bomb | process limit 32, PID limit, wall time | none found |
| T3 | Memory exhaustion | runner sampling, container limit, no swap, one container at a time | §2.7 |
| T4 | Infinite loop | CPU and wall limits in the runner, worker deadline, sweep | none found |
| T5 | Disk or output flood | tmpfs sizes, file size limit, output caps, no logs | none found |
| T6 | Network access | no network in the container; VM can't reach the host or the internet | none found |
| T7 | Reading expected answers | never in the VM | none |
| T8 | Leaking hidden data | fresh container per test; only counts and the verdict for hidden tests; no hidden measurements or exit codes shown | verdicts and counts let a determined student probe slowly (100 submissions a day) |
| T9 | Secret theft | nothing secret in the VM, image or environment | none found |
| T10 | Cross-submission interference | fresh container per step, no volumes | none found |
| T11 | Tampering with the runner or report | seccomp filter, non-dumpable runner, report secret, validation, judging outside | a route to signal the runner that was missed could turn a verdict into a platform failure |
| T12 | Compile-time abuse | compile limits, message filtering, device check | an unknown file that never ends would give "Not processed" instead of an error |
| T13 | Worker compromise through output | bounded streams, bytes only, strict report schema, no shell | low |
| T14 | Queue poisoning | payload is one id; MongoDB is re-read; Redis needs a password | low |
| T15 | Flooding | rate limits, one evaluation at a time | the queue backs up |
| T16 | Escape from the VM to the Mac | Apple's hypervisor; no shared folders | an escape would reach the developer's machine |
| T17 | Supply chain | pinned image, packages and gVisor | updates are manual; **no vulnerability scan has been run** |

## 5. Why Docker alone is not enough

Containers share a kernel, and the Docker daemon runs as root: whoever controls its socket controls that machine (here, the sandbox VM). gVisor puts a user-space kernel between the program and the VM's kernel, and the VM separates both from the Mac. Each layer has had vulnerabilities, which is why this setup is for development only. Stronger options for a public deployment include a dedicated host with Firecracker microVMs or a managed sandbox service.

## 6. What was verified, and how

Real tests run against the VM: `npm run sandbox:verify` (`worker/test/exec/`, programs in `worker/test/attacks/`). Tests with a fake Docker daemon (`worker/src/sandbox/sandbox.test.js`) show only what the adapter asks for and prove nothing about isolation.

| Control | Evidence |
|---|---|
| No host folder in the VM; no swap; no volumes | real test |
| No automatic APT job is enabled | real test |
| VM can't reach the host, the internet or DNS | real test (both layers together). `hostLoopback` alone was checked once by hand with the firewall removed |
| Container sees only loopback; nothing connects | real test |
| gVisor runtime, user, empty capabilities, no-new-privileges, seccomp active, empty environment, only fds 0–2 | real test |
| Only `/work` writable; sizes; file size and open-file limits; nothing survives a run; no setuid file | real test |
| CPU, wall, memory (four allocation styles × three limits × five), process, output and stack limits | real test |
| Runner can't be signalled, traced or forged | real test |
| Hostile compiles end as compilation errors and quote no other file | real test |
| Cleanup after success, abort, shutdown, a killed worker | real test |
| Cleanup when removal itself fails; a container outliving its deadline | fake daemon only |
| Docker stopped before and during evaluation | real test |
| Redis data loss mid-evaluation | real Redis, scripted sandbox |
| MongoDB failing while storing | simulated |
| Only the Docker socket forwarded | VM configuration inspected |
| Container settings as listed | inspected on a running container; PID limit 256, one-CPU quota and core-dump limit are not separately exercised |
| Image and VM vulnerabilities; side channels; gVisor or hypervisor flaws | **not verified** |

## 7. Known limitations

- Memory: untouched reservations aren't counted; up to 32 MiB kept in workspace files is outside the judged limit; peaks are sampled.
- CPU time is measured in steps of 10 ms and varies under virtualisation; limits close to a solution's real time give unstable verdicts.
- Stack is limited to 128 MiB by gVisor.
- The worker holds MongoDB access and hidden tests in a process on the developer's Mac; the local MongoDB has no authentication.
- If a worker is told to stop while Docker is still creating a container, the sweep removes it later.
- Images are not reproducible bit for bit: rebuilding gives a new id, and published versions are checked again.

## 8. Before code execution is exposed to anyone else

All of these:

- [ ] A dedicated Linux host that runs only the execution worker and sandbox, with automatic security updates
- [ ] gVisor there, and the whole exec suite passing on it
- [ ] An independent security review; image and host scanned, no high or critical findings
- [ ] No inbound ports except restricted SSH; egress only to MongoDB and Redis; TLS to both
- [ ] A scoped MongoDB user for the execution worker
- [ ] Time limits recalibrated and every published version validated there
- [ ] Monitoring and alerts: queue depth, `INTERNAL_ERROR` rate, containers, host resources
- [ ] A runbook: drain the queue, stop evaluation, rotate credentials, rebuild the host
- [ ] The `NODE_ENV=production` refusal removed only together with the above, as an approved decision
