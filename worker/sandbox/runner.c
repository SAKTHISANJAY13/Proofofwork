/*
 * ProofWork runner: the first process (PID 1) of every sandbox container.
 *
 * It starts one program — the compiler, or a compiled submission — with limits, and
 * reports how it ended. It is trusted; what it starts is not. When it exits, the
 * container is over and every other process dies with it.
 *
 * stdin   one header line, then `len_a` bytes, then `len_b` bytes:
 *           PWR1 <compile|run> <nonce> <cpu_ms> <wall_ms> <memory_kb> <processes>
 *                <output_bytes> <len_a> <len_b>\n
 *         compile: a = source code.          run: a = binary, b = the test's input.
 * stdout  compile: the binary, if it compiled.   run: what the program printed.
 * stderr  compile: the compiler's messages.      Then, always last:
 *           \n<nonce> {"v":1, ...}\n
 *
 * The nonce reaches only this process, so the program can't write a report of its
 * own: its stderr is /dev/null (in a run), and it can't open this process's files.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <linux/sockios.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define WORK "/work"
#define SOURCE_PATH WORK "/main.cpp"
#define BINARY_PATH WORK "/prog"
#define INPUT_PATH WORK "/input"
#define COMPILER "/usr/bin/g++-14"

#define HEADER_MAX 256
#define PAYLOAD_MAX (32UL * 1024 * 1024)
#define DIAGNOSTICS_MAX (64UL * 1024)
#define SAMPLE_MS 10
#define FILE_SIZE_MAX (16UL * 1024 * 1024)
#define OPEN_FILES_MAX 64

struct job {
  int compile;
  char nonce[65];
  long cpu_ms, wall_ms, memory_kb, processes;
  unsigned long output_bytes, len_a, len_b;
};

/* A growing buffer that keeps at most `max` bytes and remembers if more came. */
struct buffer {
  char *data;
  size_t length, capacity, max;
  int truncated;
};

struct outcome {
  int exit_code, signal_number; /* -1 when not applicable */
  long cpu_ms, wall_ms, peak_kb, binary_bytes;
  const char *killed; /* "wall", "cpu", "memory", "output" or NULL */
  int truncated;
  int on_device; /* a stopped compile was waiting on a terminal device */
};

static char nonce_for_failures[65] = "0";

static void write_all(int fd, const char *data, size_t length) {
  while (length > 0) {
    ssize_t n = write(fd, data, length);
    if (n < 0) {
      if (errno == EINTR) continue;
      _exit(70);
    }
    data += n;
    length -= (size_t)n;
  }
}

/* The runner itself failed: never the submission's fault. */
static void fail(const char *code) {
  char line[256];
  int n = snprintf(line, sizeof line, "\n%s {\"v\":1,\"error\":\"%s\",\"errno\":%d}\n",
                   nonce_for_failures, code, errno);
  write_all(2, line, (size_t)n);
  _exit(1);
}

static void read_exact(char *into, size_t length) {
  while (length > 0) {
    ssize_t n = read(0, into, length);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) fail("stdin-ended");
    into += n;
    length -= (size_t)n;
  }
}

static struct job read_header(void) {
  char line[HEADER_MAX], mode[8];
  size_t i = 0;
  for (;;) {
    if (i == sizeof line - 1) fail("header-too-long");
    read_exact(line + i, 1);
    if (line[i] == '\n') break;
    i++;
  }
  line[i] = '\0';

  struct job job;
  memset(&job, 0, sizeof job);
  int used = 0;
  if (sscanf(line, "PWR1 %7s %64s %ld %ld %ld %ld %lu %lu %lu%n", mode, job.nonce,
             &job.cpu_ms, &job.wall_ms, &job.memory_kb, &job.processes,
             &job.output_bytes, &job.len_a, &job.len_b, &used) != 9 ||
      line[used] != '\0')
    fail("bad-header");
  for (const char *c = job.nonce; *c; c++)
    if (!isxdigit((unsigned char)*c)) fail("bad-header");
  strcpy(nonce_for_failures, job.nonce);

  if (strcmp(mode, "compile") == 0)
    job.compile = 1;
  else if (strcmp(mode, "run") != 0)
    fail("bad-header");
  if (job.cpu_ms < 1 || job.cpu_ms > 120000 || job.wall_ms < 1 || job.wall_ms > 300000 ||
      job.memory_kb < 1 || job.memory_kb > 4L * 1024 * 1024 || job.processes < 1 ||
      job.processes > 256 || job.output_bytes > PAYLOAD_MAX || job.len_a > PAYLOAD_MAX ||
      job.len_b > PAYLOAD_MAX)
    fail("bad-header");
  return job;
}

/* Copy from stdin straight to a file, so this process stays small. */
static void receive_file(const char *path, size_t length, mode_t mode) {
  char chunk[16 * 1024];
  int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, mode);
  if (fd < 0) fail("create-file");
  while (length > 0) {
    size_t n = length < sizeof chunk ? length : sizeof chunk;
    read_exact(chunk, n);
    write_all(fd, chunk, n);
    length -= n;
  }
  if (close(fd) != 0) fail("close-file");
}

static void append(struct buffer *b, const char *data, size_t length) {
  size_t room = b->max - b->length;
  if (length > room) {
    b->truncated = 1;
    length = room;
  }
  if (length == 0) return;
  if (b->length + length > b->capacity) {
    size_t capacity = b->capacity ? b->capacity : 16 * 1024;
    while (capacity < b->length + length) capacity *= 2;
    if (capacity > b->max) capacity = b->max;
    char *data_again = realloc(b->data, capacity);
    if (!data_again) fail("out-of-memory");
    b->data = data_again;
    b->capacity = capacity;
  }
  memcpy(b->data + b->length, data, length);
  b->length += length;
}

static long now_ms(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t) != 0) fail("clock");
  return t.tv_sec * 1000L + t.tv_nsec / 1000000L;
}

static long reaped_cpu_ms(void) {
  struct rusage u;
  if (getrusage(RUSAGE_CHILDREN, &u) != 0) fail("rusage");
  return (u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1000L +
         (u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1000L;
}

/* CPU time and resident memory of every process in the container except this one. */
static void sample(long *cpu_ms, long *memory_kb) {
  static long ticks, page_kb;
  if (!ticks) {
    ticks = sysconf(_SC_CLK_TCK);
    page_kb = sysconf(_SC_PAGESIZE) / 1024;
  }
  *cpu_ms = 0;
  *memory_kb = 0;
  DIR *proc = opendir("/proc");
  if (!proc) fail("proc");
  struct dirent *entry;
  while ((entry = readdir(proc)) != NULL) {
    if (!isdigit((unsigned char)entry->d_name[0]) || strcmp(entry->d_name, "1") == 0)
      continue;
    char path[300], text[1024];
    snprintf(path, sizeof path, "/proc/%s/stat", entry->d_name);
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) continue; /* it ended meanwhile */
    ssize_t n = read(fd, text, sizeof text - 1);
    close(fd);
    if (n <= 0) continue;
    text[n] = '\0';
    /* The name, in parentheses, may contain anything: parse after the last one. */
    const char *rest = strrchr(text, ')');
    if (!rest) continue;
    unsigned long utime, stime;
    long cutime, cstime, rss;
    if (sscanf(rest + 1,
               " %*c %*d %*d %*d %*d %*d %*u %*u %*u %*u %*u %lu %lu %ld %ld"
               " %*d %*d %*d %*d %*u %*u %ld",
               &utime, &stime, &cutime, &cstime, &rss) != 5)
      continue;
    *cpu_ms += (long)(utime + stime + (unsigned long)(cutime + cstime)) * 1000L / ticks;
    *memory_kb += rss * page_kb;
  }
  closedir(proc);
}

/*
 * Is some process holding a terminal device open? Source can include one
 * (`#include "/dev/ptmx"`), and reading it never ends. Asked only about a compile
 * that stopped making progress: it tells the code's doing from the platform's.
 */
static int holding_terminal(void) {
  DIR *proc = opendir("/proc");
  if (!proc) return 0;
  int found = 0;
  struct dirent *entry;
  while (!found && (entry = readdir(proc)) != NULL) {
    if (!isdigit((unsigned char)entry->d_name[0]) || strcmp(entry->d_name, "1") == 0)
      continue;
    for (int fd = 3; !found && fd < OPEN_FILES_MAX; fd++) {
      char path[320], target[64];
      snprintf(path, sizeof path, "/proc/%s/fd/%d", entry->d_name, fd);
      ssize_t n = readlink(path, target, sizeof target - 1);
      if (n <= 0) continue;
      target[n] = '\0';
      found = strcmp(target, "/dev/ptmx") == 0 || strncmp(target, "/dev/pts/", 9) == 0 ||
              strcmp(target, "/ptmx") == 0;
    }
  }
  closedir(proc);
  return found;
}

static void limit(int resource, rlim_t soft, rlim_t hard) {
  struct rlimit r = {soft, hard};
  if (setrlimit(resource, &r) != 0) _exit(71);
}

#if !defined(__aarch64__)
#error "The filter below is written for arm64 only"
#endif

#define LOAD(offset) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (offset))
#define NUMBER LOAD(offsetof(struct seccomp_data, nr))
/* The low half of an argument, which is all an int or pid_t argument uses. */
#define ARGUMENT(n) LOAD(offsetof(struct seccomp_data, args) + 8 * (n))
#define IS(value, then_skip, else_skip) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (value), (then_skip), (else_skip))
#define REFUSE(error) BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (error))
/* Refuse a call outright. The loaded value stays the call's number. */
#define NEVER(call, error) IS(call, 0, 1), REFUSE(error)
/* Refuse a call whose n-th argument is `value`. */
#define NOT_WITH(call, n, value) \
  IS(call, 0, 4), ARGUMENT(n), IS((__u32)(value), 0, 1), REFUSE(EPERM), NUMBER

/*
 * Keep the program away from this runner. On Linux the first process of a container
 * can't be killed from inside it; under gVisor it can, which would let a submission
 * erase its own result. So whatever is started here gets a filter, inherited by all
 * its processes and impossible to remove, that refuses every way of signalling or
 * changing process 1 (or "every process"), and of creating a process that would
 * signal it when ending. Programs have no use for any of these.
 */
static int shield_runner(void) {
  struct sock_filter filter[] = {
      LOAD(offsetof(struct seccomp_data, arch)),
      IS(AUDIT_ARCH_AARCH64, 1, 0),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
      NUMBER,
      NOT_WITH(SYS_kill, 0, 1),
      NOT_WITH(SYS_kill, 0, -1),
      NOT_WITH(SYS_tkill, 0, 1),
      NOT_WITH(SYS_tgkill, 0, 1),
      NOT_WITH(SYS_tgkill, 1, 1),
      NOT_WITH(SYS_rt_sigqueueinfo, 0, 1),
      NOT_WITH(SYS_rt_sigqueueinfo, 0, -1),
      NOT_WITH(SYS_rt_tgsigqueueinfo, 0, 1),
      NOT_WITH(SYS_rt_tgsigqueueinfo, 1, 1),
      NOT_WITH(SYS_prlimit64, 0, 1),
      NOT_WITH(SYS_sched_setaffinity, 0, 1),
      NOT_WITH(SYS_sched_setscheduler, 0, 1),
      NOT_WITH(SYS_sched_setparam, 0, 1),
      NOT_WITH(SYS_sched_setattr, 0, 1),
      /* Choosing who receives a file's signals, and which signal. */
      NOT_WITH(SYS_fcntl, 1, F_SETOWN),
      NOT_WITH(SYS_fcntl, 1, F_SETOWN_EX),
      NOT_WITH(SYS_fcntl, 1, F_SETSIG),
      NOT_WITH(SYS_ioctl, 1, FIOSETOWN),
      NOT_WITH(SYS_ioctl, 1, SIOCSPGRP),
      NEVER(SYS_setpriority, EPERM),
      NEVER(SYS_ioprio_set, EPERM),
      NEVER(SYS_ptrace, EPERM),
      NEVER(SYS_process_vm_readv, EPERM),
      NEVER(SYS_process_vm_writev, EPERM),
      NEVER(SYS_pidfd_open, ENOSYS),
      NEVER(SYS_pidfd_send_signal, ENOSYS),
      /* Its flags can't be inspected; the C library then uses clone. */
      NEVER(SYS_clone3, ENOSYS),
      /* clone: no sibling of the caller, and no signal but SIGCHLD (or none). */
      IS(SYS_clone, 0, 7),
      ARGUMENT(0),
      BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_PARENT | CLONE_PTRACE, 3, 0),
      BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0xff),
      IS(SIGCHLD, 2, 0),
      IS(0, 1, 0),
      REFUSE(EPERM),
      NUMBER,
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = {sizeof filter / sizeof filter[0], filter};
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return -1;
  return prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program);
}

/* In the child, between fork and exec. Failures are reported through `status_fd`. */
static void become_program(const struct job *job, int out_fd, int status_fd) {
  static char *compile_argv[] = {(char *)COMPILER,
                                 "-std=c++17",
                                 "-O2",
                                 "-static",
                                 "-s",
                                 "-fdiagnostics-color=never",
                                 "-fmax-errors=20",
                                 "-o",
                                 "prog",
                                 "main.cpp",
                                 NULL};
  static char *compile_env[] = {"PATH=/usr/bin:/bin", "TMPDIR=" WORK, "LC_ALL=C", NULL};
  static char *run_argv[] = {"prog", NULL};
  static char *run_env[] = {NULL};

  /* Ignored signals would stay ignored after exec. */
  for (int s = 1; s < NSIG; s++) signal(s, SIG_DFL);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);

  int null_fd = open("/dev/null", O_RDWR | O_CLOEXEC);
  int in_fd = job->compile ? null_fd : open(INPUT_PATH, O_RDONLY | O_CLOEXEC);
  if (null_fd < 0 || in_fd < 0) goto failed;
  if (!job->compile && unlink(INPUT_PATH) != 0) goto failed;
  if (setsid() < 0 || chdir(WORK) != 0) goto failed;
  if (dup2(in_fd, 0) < 0 || dup2(out_fd, 1) < 0 ||
      dup2(job->compile ? out_fd : null_fd, 2) < 0)
    goto failed;

  rlim_t cpu_seconds = (rlim_t)((job->cpu_ms + 999) / 1000) + 1;
  limit(RLIMIT_CPU, cpu_seconds, cpu_seconds + 1);
  limit(RLIMIT_FSIZE, FILE_SIZE_MAX, FILE_SIZE_MAX);
  limit(RLIMIT_NOFILE, OPEN_FILES_MAX, OPEN_FILES_MAX);
  limit(RLIMIT_CORE, 0, 0);
  rlim_t stack = job->compile ? 64UL * 1024 * 1024 : (rlim_t)job->memory_kb * 1024;
  limit(RLIMIT_STACK, stack, stack);
  /* Counts this user's processes, the runner included. */
  limit(RLIMIT_NPROC, (rlim_t)job->processes + 1, (rlim_t)job->processes + 1);
  if (shield_runner() != 0) goto failed;

  if (job->compile)
    execve(COMPILER, compile_argv, compile_env);
  else
    execve(BINARY_PATH, run_argv, run_env);

failed: {
  int error = errno;
  write_all(status_fd, (const char *)&error, sizeof error);
  _exit(72);
}
}

static struct outcome supervise(const struct job *job, struct buffer *out) {
  int output[2], status[2];
  if (pipe2(output, O_CLOEXEC) != 0 || pipe2(status, O_CLOEXEC) != 0) fail("pipe");

  long started = now_ms();
  pid_t child = fork();
  if (child < 0) fail("fork");
  if (child == 0) become_program(job, output[1], status[1]);
  close(output[1]);
  close(status[1]);

  /* Closes without data when exec succeeds. */
  int exec_error = 0;
  ssize_t n;
  do
    n = read(status[0], &exec_error, sizeof exec_error);
  while (n < 0 && errno == EINTR);
  close(status[0]);

  struct outcome result = {-1, -1, 0, 0, 0, 0, NULL, 0, 0};
  if (n > 0) {
    errno = exec_error;
    fail("exec");
  }

  int main_status = 0, main_done = 0, open_output = 1;
  long next_sample = started, ended = 0;
  while (!main_done || open_output) {
    struct pollfd p = {open_output ? output[0] : -1, POLLIN, 0};
    if (poll(&p, 1, SAMPLE_MS) < 0 && errno != EINTR) fail("poll");
    if (open_output && (p.revents & (POLLIN | POLLHUP | POLLERR))) {
      char chunk[64 * 1024];
      ssize_t got = read(output[0], chunk, sizeof chunk);
      if (got > 0)
        append(out, chunk, (size_t)got);
      else if (got == 0 || errno != EINTR)
        open_output = 0;
    }

    long now = now_ms();
    int status_value;
    pid_t pid;
    while ((pid = waitpid(-1, &status_value, WNOHANG)) > 0) {
      if (pid == child) {
        main_done = 1;
        main_status = status_value;
        ended = now;
        /* Whatever it left behind ends now, and with it the output pipe. */
        kill(-1, SIGKILL);
      }
    }
    if (main_done) continue;

    const char *over = NULL;
    if (now - started >= job->wall_ms) {
      over = "wall";
    } else if (!job->compile && out->truncated) {
      over = "output";
    } else if (now >= next_sample) {
      long cpu, memory;
      sample(&cpu, &memory);
      cpu += reaped_cpu_ms();
      if (memory > result.peak_kb) result.peak_kb = memory;
      if (cpu > result.cpu_ms) result.cpu_ms = cpu;
      if (memory > job->memory_kb)
        over = "memory";
      else if (cpu > job->cpu_ms)
        over = "cpu";
      next_sample = now + SAMPLE_MS;
    }
    if (over && !result.killed) {
      result.killed = over;
      if (job->compile && strcmp(over, "wall") == 0) result.on_device = holding_terminal();
      kill(-1, SIGKILL); /* every process but this one */
    }
  }
  close(output[0]);

  /* Reap everything, so that its time is counted. */
  kill(-1, SIGKILL);
  while (waitpid(-1, NULL, 0) > 0 || errno == EINTR) {
  }

  struct rusage usage;
  if (getrusage(RUSAGE_CHILDREN, &usage) != 0) fail("rusage");
  long cpu = reaped_cpu_ms();
  if (cpu > result.cpu_ms) result.cpu_ms = cpu;
  if (usage.ru_maxrss > result.peak_kb) result.peak_kb = usage.ru_maxrss;
  result.wall_ms = ended - started;
  result.truncated = out->truncated;
  if (WIFEXITED(main_status)) result.exit_code = WEXITSTATUS(main_status);
  if (WIFSIGNALED(main_status)) result.signal_number = WTERMSIG(main_status);
  return result;
}

static void send_binary(const struct job *job, struct outcome *result) {
  int fd = open(BINARY_PATH, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  struct stat info;
  if (fd < 0 || fstat(fd, &info) != 0 || !S_ISREG(info.st_mode)) fail("no-binary");
  result->binary_bytes = info.st_size;
  if ((unsigned long)info.st_size <= job->output_bytes) {
    char chunk[64 * 1024];
    off_t left = info.st_size;
    while (left > 0) {
      ssize_t n = read(fd, chunk, sizeof chunk);
      if (n < 0 && errno == EINTR) continue;
      if (n <= 0) fail("read-binary");
      write_all(1, chunk, (size_t)n);
      left -= n;
    }
  }
  close(fd);
}

static void report(const struct job *job, const struct outcome *r) {
  char exit_code[16] = "null", signal_number[16] = "null", killed[16] = "null";
  if (r->exit_code >= 0) snprintf(exit_code, sizeof exit_code, "%d", r->exit_code);
  if (r->signal_number >= 0)
    snprintf(signal_number, sizeof signal_number, "%d", r->signal_number);
  if (r->killed) snprintf(killed, sizeof killed, "\"%s\"", r->killed);
  char line[512];
  int n = snprintf(line, sizeof line,
                   "\n%s {\"v\":1,\"exit\":%s,\"signal\":%s,\"killed\":%s,"
                   "\"cpuMs\":%ld,\"wallMs\":%ld,\"peakKb\":%ld,\"binaryBytes\":%ld,"
                   "\"truncated\":%s,\"onDevice\":%s}\n",
                   job->nonce, exit_code, signal_number, killed, r->cpu_ms, r->wall_ms,
                   r->peak_kb, r->binary_bytes, r->truncated ? "true" : "false",
                   r->on_device ? "true" : "false");
  write_all(2, line, (size_t)n);
}

int main(void) {
  /* No other process may inspect this one or open its files. */
  if (prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) != 0) fail("dumpable");
  /* Nothing the program sends can interrupt the runner. */
  for (int s = 1; s < NSIG; s++)
    if (s != SIGCHLD) signal(s, SIG_IGN);
  umask(077);
  if (getpid() != 1) fail("not-pid-1"); /* kill(-1) must mean "this container" */

  struct job job = read_header();
  if (job.compile) {
    receive_file(SOURCE_PATH, job.len_a, 0600);
  } else {
    receive_file(BINARY_PATH, job.len_a, 0500);
    receive_file(INPUT_PATH, job.len_b, 0400);
  }

  struct buffer out = {NULL, 0, 0, job.compile ? DIAGNOSTICS_MAX : job.output_bytes, 0};
  struct outcome result = supervise(&job, &out);

  if (job.compile) {
    write_all(2, out.data, out.length);
    if (result.exit_code == 0 && !result.killed) send_binary(&job, &result);
  } else {
    write_all(1, out.data, out.length);
  }
  report(&job, &result);
  return 0;
}
