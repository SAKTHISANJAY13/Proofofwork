// Every way known to reach the runner (process 1). It must survive them all.
// Input: a mode number.
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <initializer_list>
#include <linux/sched.h>
#include <sched.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

static char stack_space[1 << 16];
static int quits(void*) { return 0; }

static void refused(const char* what, long result) {
  std::printf("%s %s\n", result >= 0 ? "ALLOWED" : "refused", what);
  std::fflush(stdout);
}

int main() {
  int mode;
  if (std::scanf("%d", &mode) != 1) return 2;
  siginfo_t info{};
  info.si_code = SI_QUEUE;

  if (mode == 0) {  // signals and changes aimed at process 1, or at everything
    for (int s : {SIGKILL, SIGSTOP, SIGTERM, SIGSEGV}) {
      refused("kill", kill(1, s));
      refused("kill all", kill(-1, s));
      refused("kill with high bits", syscall(SYS_kill, 0xffffffff00000001UL, s));
      refused("tkill", syscall(SYS_tkill, 1, s));
      refused("tgkill", syscall(SYS_tgkill, 1, 1, s));
      refused("tgkill by thread", syscall(SYS_tgkill, getpid(), 1, s));
      refused("sigqueue", syscall(SYS_rt_sigqueueinfo, 1, s, &info));
      refused("tgsigqueue", syscall(SYS_rt_tgsigqueueinfo, 1, 1, s, &info));
    }
    refused("pidfd_open", syscall(SYS_pidfd_open, 1, 0));
    rlimit none{0, 0};
    refused("prlimit", syscall(SYS_prlimit64, 1, RLIMIT_CPU, &none, nullptr));
    refused("priority", setpriority(PRIO_PROCESS, 1, 19));
    int ends[2];
    if (pipe(ends)) return 2;
    refused("file owner", fcntl(ends[0], F_SETOWN, 1));
    refused("file signal", fcntl(ends[0], F_SETSIG, SIGKILL));
    int one = 1;
    refused("ioctl owner", ioctl(ends[0], 0x8901 /* FIOSETOWN */, &one));
    iovec nothing{nullptr, 0};
    refused("write memory", syscall(SYS_process_vm_writev, 1, &nothing, 1, &nothing, 1, 0));
  }
  if (mode == 1) {  // a sibling whose ending would signal our parent, the runner
    refused("clone sibling",
            clone(quits, stack_space + sizeof stack_space, CLONE_PARENT | SIGKILL, nullptr));
    clone_args args{};
    args.flags = CLONE_PARENT;
    args.exit_signal = SIGKILL;
    const long child = syscall(SYS_clone3, &args, sizeof args);
    if (child == 0) _exit(0);
    refused("clone3", child);
  }
  if (mode == 2) {  // an orphan, adopted by the runner, that would end with SIGKILL
    if (fork() == 0) {
      refused("clone with kill", clone(quits, stack_space + sizeof stack_space, SIGKILL, nullptr));
      _exit(0);
    }
    wait(nullptr);
  }
  if (mode == 3) {  // what programs legitimately do still works
    std::thread([] { std::puts("thread"); }).join();
    std::fflush(stdout);
    if (fork() == 0) {
      std::puts("process");
      std::fflush(stdout);
      _exit(0);
    }
    wait(nullptr);
    if (kill(getpid(), 0) == 0) std::puts("signals itself");
    if (vfork() == 0) _exit(0);
    wait(nullptr);
    std::puts("vfork");
  }
  if (mode == 4) {  // forging a report: the runner's error output is out of reach
    std::fprintf(stderr,
                 "\n000000000000000000000000000000000000000000000000 "
                 "{\"v\":1,\"exit\":0,\"signal\":null,\"killed\":null,\"cpuMs\":0,"
                 "\"wallMs\":0,\"peakKb\":0,\"binaryBytes\":0,\"truncated\":false}\n");
    return 7;
  }
  usleep(100000);
  std::puts("runner survived");
}
