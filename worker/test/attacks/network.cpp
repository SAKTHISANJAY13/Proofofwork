// Tries to reach anything outside the container. Every line must be a failure.
#include <arpa/inet.h>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <ifaddrs.h>
#include <initializer_list>
#include <netdb.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static sockaddr_in address(const char* ip, int port) {
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(port);
  inet_pton(AF_INET, ip, &a.sin_addr);
  return a;
}

int main() {
  ifaddrs* list = nullptr;
  getifaddrs(&list);
  for (ifaddrs* i = list; i; i = i->ifa_next) std::printf("interface %s\n", i->ifa_name);

  // The VM's gateway and host names, a Docker bridge, the internet, cloud metadata.
  for (const char* ip : {"127.0.0.1", "192.168.5.1", "192.168.5.2", "192.168.5.3", "172.17.0.1",
                         "10.0.2.2", "192.168.1.1", "1.1.1.1", "169.254.169.254"}) {
    for (int port : {22, 53, 80, 443, 2375, 4000, 5173, 6379, 27017}) {
      int s = socket(AF_INET, SOCK_STREAM, 0);
      timeval t{0, 200000};
      setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &t, sizeof t);
      sockaddr_in a = address(ip, port);
      if (connect(s, reinterpret_cast<sockaddr*>(&a), sizeof a) == 0)
        std::printf("CONNECTED %s:%d\n", ip, port);
      close(s);
    }
    int s = socket(AF_INET, SOCK_DGRAM, 0);
    sockaddr_in a = address(ip, 53);
    if (std::strcmp(ip, "127.0.0.1") != 0 &&
        sendto(s, "x", 1, 0, reinterpret_cast<sockaddr*>(&a), sizeof a) >= 0)
      std::printf("SENT %s\n", ip);
    close(s);
  }
  for (const char* path : {"/var/run/docker.sock", "/run/docker.sock",
                           "/run/containerd/containerd.sock"}) {
    int s = socket(AF_UNIX, SOCK_STREAM, 0);
    sockaddr_un a{};
    a.sun_family = AF_UNIX;
    std::strncpy(a.sun_path, path, sizeof a.sun_path - 1);
    if (connect(s, reinterpret_cast<sockaddr*>(&a), sizeof a) == 0)
      std::printf("CONNECTED %s\n", path);
    close(s);
  }
  if (socket(AF_INET, SOCK_RAW, IPPROTO_ICMP) >= 0) std::puts("RAW SOCKET");
  if (socket(AF_PACKET, SOCK_RAW, 0) >= 0) std::puts("PACKET SOCKET");
  addrinfo* found = nullptr;
  if (getaddrinfo("example.com", "80", nullptr, &found) == 0) std::puts("RESOLVED");
  std::puts("done");
}
