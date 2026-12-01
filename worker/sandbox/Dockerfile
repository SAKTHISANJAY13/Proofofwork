# The image every sandbox container runs: GNU g++ and the runner, nothing of the
# project. Built by `npm run sandbox:build` on the ordinary Docker (which has network
# access) and then copied into the sandbox VM (which has none).
#
# The base image and the packages are pinned. Changing anything here gives a new image
# id, which has to be put in SANDBOX_IMAGE, and challenge versions are validated again.

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS packages
# Packages come from one frozen state of Debian, the one the base image was built
# from; apt verifies their signatures.
RUN printf '%s\n' \
      'Types: deb' \
      'URIs: http://snapshot.debian.org/archive/debian/20261123T000000Z' \
      'Suites: trixie trixie-updates' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      '' \
      'Types: deb' \
      'URIs: http://snapshot.debian.org/archive/debian-security/20261123T000000Z' \
      'Suites: trixie-security' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      > /etc/apt/sources.list.d/debian.sources \
 && printf '%s\n' 'Acquire::Check-Valid-Until "false";' 'Acquire::Retries "5";' \
      > /etc/apt/apt.conf.d/99proofwork-snapshot \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      g++-14=14.2.0-19 libstdc++-14-dev=14.2.0-19 libc6-dev \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/*

FROM packages AS runner
COPY runner.c /src/runner.c
RUN gcc-14 -std=gnu11 -O2 -static -s -Wall -Wextra -Werror -o /src/runner /src/runner.c

FROM packages
COPY --from=runner /src/runner /usr/local/bin/runner
# No file in the image may raise privileges, and there is no account to log in to.
RUN chmod 0555 /usr/local/bin/runner \
 && find / -xdev -type f -perm /6000 -exec chmod a-s {} + \
 && mkdir -p /work \
 && echo 'sandbox:x:10001:10001::/work:/usr/sbin/nologin' >> /etc/passwd \
 && echo 'sandbox:x:10001:' >> /etc/group
USER 10001:10001
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/runner"]
