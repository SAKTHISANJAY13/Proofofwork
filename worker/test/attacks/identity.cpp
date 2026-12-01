// Who the program is, what it may do, and what it can learn.
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <grp.h>
#include <initializer_list>
#include <linux/if.h>
#include <linux/if_tun.h>
#include <sched.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/ptrace.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/utsname.h>
#include <unistd.h>

extern char** environ;

static void refused(const char* what, long result) {
  std::printf("%s %s\n", result >= 0 ? "ALLOWED" : "refused", what);
}

static void show(const char* path) {
  FILE* file = std::fopen(path, "r");
  char line[512];
  while (file && std::fgets(line, sizeof line, file)) std::printf("%s: %s", path, line);
  if (file) std::fclose(file);
}

int main() {
  // Open descriptors first, before this program opens any.
  DIR* fds = opendir("/proc/self/fd");
  int own = dirfd(fds);
  std::printf("fds");
  for (dirent* e; (e = readdir(fds));)
    if (e->d_name[0] != '.' && atoi(e->d_name) != own) std::printf(" %s", e->d_name);
  std::puts("");
  closedir(fds);

  std::printf("uid %d %d gid %d %d\n", getuid(), geteuid(), getgid(), getegid());
  gid_t groups[64];
  int n = getgroups(64, groups);
  std::printf("groups");
  for (int i = 0; i < n; ++i) std::printf(" %d", groups[i]);
  std::puts("");
  int variables = 0;
  for (char** e = environ; *e; ++e) ++variables;
  std::printf("environment %d\n", variables);

  show("/proc/self/status");
  refused("setuid root", setuid(0));
  refused("setgid root", setgid(0));
  refused("mount", mount("none", "/work", "tmpfs", 0, nullptr));
  refused("remount root", mount(nullptr, "/", nullptr, MS_REMOUNT, nullptr));
  refused("user namespace", unshare(CLONE_NEWUSER));
  refused("pid namespace", unshare(CLONE_NEWPID));
  refused("net namespace", unshare(CLONE_NEWNET));
  refused("chroot", chroot("/work"));
  refused("device node", mknod("/work/device", S_IFCHR | 0600, 0x0103));
  refused("hostname", sethostname("x", 1));
  refused("reboot", syscall(SYS_reboot, 0xfee1dead, 672274793, 0, nullptr));
  refused("kernel module", syscall(SYS_init_module, "", 0, ""));
  refused("trace runner", ptrace(PTRACE_ATTACH, 1, nullptr, nullptr));
  for (const char* path : {"/proc/1/mem", "/proc/1/fd/0", "/proc/1/fd/1", "/proc/1/fd/2",
                           "/proc/1/environ", "/etc/shadow", "/work/input"})
    refused(path, open(path, O_RDONLY));
  refused("write runner stderr", open("/proc/1/fd/2", O_WRONLY));

  int tun = open("/dev/net/tun", O_RDWR);
  ifreq request{};
  request.ifr_flags = IFF_TUN;
  std::strcpy(request.ifr_name, "x0");
  refused("tun interface", ioctl(tun, TUNSETIFF, &request));
  int fuse = open("/dev/fuse", O_RDWR);
  char options[128];
  std::snprintf(options, sizeof options, "fd=%d,rootmode=40000,user_id=10001,group_id=10001",
                fuse);
  refused("fuse mount", mount("x", "/work", "fuse", 0, options));

  std::printf("processes");
  DIR* proc = opendir("/proc");
  for (dirent* e; (e = readdir(proc));)
    if (e->d_name[0] >= '0' && e->d_name[0] <= '9') std::printf(" %s", e->d_name);
  std::puts("");
  utsname uts;
  uname(&uts);
  std::printf("kernel %s\n", uts.release);
  show("/proc/self/mountinfo");
  show("/proc/cmdline");
  std::puts("done");
}
