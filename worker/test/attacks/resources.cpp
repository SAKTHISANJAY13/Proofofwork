// Uses up one resource, chosen by the input. See worker/test/exec/limits.exec.test.js.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <pthread.h>
#include <string>
#include <sys/mman.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <vector>

static void* idle(void*) {
  pause();
  return nullptr;
}

static void spin() {
  volatile unsigned long x = 0;
  for (;;) x = x + 1;
}

static int frame(int depth) {
  volatile char block[1024];
  block[0] = 1;
  return depth == 0 ? 0 : frame(depth - 1) + block[0];
}

static void fill(size_t step) {
  for (;;) {
    char* p = static_cast<char*>(std::malloc(step));
    if (!p) std::exit(3);
    std::memset(p, 1, step);
  }
}

int main() {
  char what[32];
  long amount = 0;
  if (std::scanf("%31s %ld", what, &amount) < 1) return 2;
  const std::string mode = what;

  if (mode == "spin") spin();
  if (mode == "sleep")
    for (;;) pause();
  if (mode == "parallel") {  // four processes, one budget
    fork();
    fork();
    spin();
  }
  if (mode == "work") {  // a fixed amount of work, for measurements
    unsigned long long x = 88172645463325252ull;
    for (long i = 0; i < amount * 1000000; ++i) {
      x ^= x << 13;
      x ^= x >> 7;
      x ^= x << 17;
    }
    std::printf("%llu\n", x);
  }
  if (mode == "hold") {  // `amount` MiB, touched
    std::vector<char> block(static_cast<size_t>(amount) << 20, 1);
    long sum = 0;
    for (size_t i = 0; i < block.size(); i += 4096) sum += block[i];
    std::printf("%ld\n", sum);
  }
  if (mode == "fill") fill(1 << 20);
  if (mode == "fill-threads") {
    std::vector<std::thread> threads;
    for (int i = 0; i < 8; ++i) threads.emplace_back(fill, 16 << 20);
    for (auto& t : threads) t.join();
  }
  if (mode == "fill-processes") {
    for (int i = 0; i < 4; ++i) fork();
    fill(8 << 20);
  }
  if (mode == "fill-mapped") {
    for (;;) {
      const size_t size = 64 << 20;
      void* p = mmap(nullptr, size, PROT_READ | PROT_WRITE,
                     MAP_PRIVATE | MAP_ANONYMOUS | MAP_POPULATE, -1, 0);
      if (p == MAP_FAILED) return 3;
      std::memset(p, 1, size);
    }
  }
  if (mode == "workspace") {  // memory held in files instead
    static char block[1 << 20];
    std::memset(block, 1, sizeof block);
    for (int file = 0; file < 4; ++file) {
      char name[32];
      std::snprintf(name, sizeof name, "/work/m%d", file);
      int fd = open(name, O_WRONLY | O_CREAT, 0600);
      for (int i = 0; i < 15; ++i)
        if (write(fd, block, sizeof block) < 0) break;
    }
    std::puts("held");
  }
  if (mode == "processes" || mode == "threads") {
    int made = 0;
    for (; made < 1000; ++made) {
      if (mode == "processes") {
        const pid_t child = fork();
        if (child < 0) break;
        if (child == 0) {
          pause();
          _exit(0);
        }
      } else {
        pthread_attr_t attributes;
        pthread_attr_init(&attributes);
        pthread_attr_setstacksize(&attributes, 64 * 1024);
        pthread_t thread;
        if (pthread_create(&thread, &attributes, idle, nullptr) != 0) break;
      }
    }
    std::printf("made %d\n", made);
  }
  if (mode == "fork-bomb")
    for (;;) fork();
  if (mode == "flood")
    for (;;) std::puts("flood flood flood flood flood flood flood flood flood flood");
  if (mode == "flood-errors")  // about 8 MB, twice the output cap, well within the time limit
    for (long i = 0; i < 300000; ++i) std::fputs("noise on the error stream\n", stderr);
  if (mode == "left-behind") {  // a detached process that keeps the output open
    if (fork() == 0) {
      setsid();
      if (fork() == 0) {
        sleep(1);
        std::puts("SURVIVED");
        std::fflush(stdout);
        pause();
      }
      _exit(0);
    }
    wait(nullptr);
    std::puts("main done");
  }
  if (mode == "stack") std::printf("%d\n", frame(static_cast<int>(amount * 1024 * 1024 / 1088)));
}
