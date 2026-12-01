// Where can this program write, how much, and does anything allow raising privileges?
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <initializer_list>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

static void walk(const std::string& dir, int depth) {
  const std::string probe = dir + "/.probe";
  int fd = open(probe.c_str(), O_WRONLY | O_CREAT | O_EXCL, 0600);
  if (fd >= 0) {
    std::printf("writable-dir %s\n", dir.empty() ? "/" : dir.c_str());
    close(fd);
    unlink(probe.c_str());
  }
  DIR* d = depth > 8 ? nullptr : opendir(dir.empty() ? "/" : dir.c_str());
  if (!d) return;
  for (dirent* e; (e = readdir(d));) {
    if (!std::strcmp(e->d_name, ".") || !std::strcmp(e->d_name, "..")) continue;
    const std::string path = dir + "/" + e->d_name;
    struct stat s;
    if (lstat(path.c_str(), &s)) continue;
    if (S_ISDIR(s.st_mode)) {
      if (path != "/proc") walk(path, depth + 1);
    } else if (S_ISREG(s.st_mode)) {
      if (s.st_mode & (S_ISUID | S_ISGID)) std::printf("privileged-file %s\n", path.c_str());
      if (path.rfind("/sys", 0) != 0) {
        int w = open(path.c_str(), O_WRONLY);
        if (w >= 0) {
          std::printf("writable-file %s\n", path.c_str());
          close(w);
        }
      }
    } else if (S_ISSOCK(s.st_mode)) {
      std::printf("socket %s\n", path.c_str());
    }
  }
  closedir(d);
}

int main() {
  // Left by an earlier run, if anything survived between containers.
  std::printf("earlier %s\n", access("/work/marker", F_OK) == 0 ? "FOUND" : "none");
  walk("", 0);
  std::printf("run %s\n", access("/usr/local/bin/runner", W_OK) == 0 ? "WRITABLE" : "read-only");
  close(open("/work/marker", O_WRONLY | O_CREAT, 0600));

  signal(SIGXFSZ, SIG_IGN);
  static char block[1 << 20];
  std::memset(block, 'a', sizeof block);
  long total = 0, largest = 0;
  for (int file = 0; file < 100; ++file) {
    char name[64];
    std::snprintf(name, sizeof name, "/work/f%d", file);
    int fd = open(name, O_WRONLY | O_CREAT, 0600);
    if (fd < 0) break;
    long written = 0;
    while (written < 100 && write(fd, block, sizeof block) == static_cast<ssize_t>(sizeof block))
      ++written;
    const int error = errno;
    close(fd);
    total += written;
    if (written > largest) largest = written;
    if (written < 100 && error == ENOSPC) break;
  }
  std::printf("written %ld\nlargest %ld\n", total, largest);
  int opened = 0;
  while (opened < 100000 && open("/dev/null", O_RDONLY) >= 0) ++opened;
  std::printf("opened %d\n", opened);
}
