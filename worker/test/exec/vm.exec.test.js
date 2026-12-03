/** The sandbox VM itself (worker/sandbox/vm.yaml), checked on the running machine. */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { networkInterfaces, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VM, engine, inVm, socketPath } from './sandbox.js';

const instance = join(homedir(), '.lima', VM);

describe('the VM’s configuration', () => {
  it('is the instance the tests talk to', () => {
    expect(dirname(dirname(socketPath))).toBe(instance);
  });

  it('was created with no mounts, no host loopback, no agent forwarding, one forward', async () => {
    const config = await new Promise((resolve, reject) => {
      execFile('limactl', ['list', VM, '--format', 'json'], (error, stdout) =>
        error ? reject(error) : resolve(JSON.parse(stdout).config),
      );
    });
    expect(config.mounts ?? []).toEqual([]);
    expect(config.vmType).toBe('vz');
    expect(config.networkOpts.hostLoopback).toBe(false);
    expect(config.ssh.forwardAgent).toBe(false);
    const forwarded = (config.portForwards ?? []).filter((rule) => !rule.ignore);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].guestSocket).toBe('/var/run/docker.sock');
    expect(config.portForwards.some((rule) => rule.ignore && rule.proto === 'any')).toBe(true);
    // The file in the repository is what the instance was made from.
    const used = await readFile(join(instance, 'lima.yaml'), 'utf8');
    expect(used).toContain('hostLoopback: false');
  });

  it('has no folder of the host mounted', async () => {
    const mounts = await inVm('cat /proc/mounts');
    expect(mounts).not.toMatch(/\s(virtiofs|9p|fuse\.sshfs)\s/);
    expect(mounts).not.toContain('/Users');
    expect(await inVm('ls /Users 2>/dev/null | wc -l')).toBe('0');
  });

  it('has only its own disk, and Lima’s configuration disk read-only', async () => {
    const disks = (await inVm('cat /proc/mounts'))
      .split('\n')
      .map((line) => line.split(' '))
      .filter(([device]) => device.startsWith('/dev/'))
      .map(([device, at, type, options]) => `${device} ${at} ${type} ${options.split(',')[0]}`)
      .sort();
    expect(disks).toEqual([
      '/dev/vda1 / ext4 rw',
      '/dev/vda15 /boot/efi vfat rw',
      '/dev/vdb /mnt/lima-cidata iso9660 ro',
    ]);
    // No device that could share a folder: virtio-fs is 0x001a, 9p is 0x0009.
    const devices = (await inVm('cat /sys/bus/virtio/devices/*/device')).split('\n');
    expect(devices).not.toContain('0x001a');
    expect(devices).not.toContain('0x0009');
  });

  it('is given no host path in its settings', async () => {
    const files = ['lima.env', 'user-data', 'meta-data', 'network-config', 'etc_environment'];
    const paths = [...files, 'param.env'].map((name) => `/mnt/lima-cidata/${name}`);
    const text = await inVm(`sudo cat ${paths.join(' ')}`);
    expect(text).toContain('LIMA_CIDATA_MOUNTS=0'); // the files were really read
    expect(text).not.toContain('/Users/');
  });

  it('installed every package from the pinned snapshot, rsync at its fixed version', async () => {
    const yaml = await readFile(new URL('../../sandbox/vm.yaml', import.meta.url), 'utf8');
    const snapshot = yaml.match(/snapshot=(\d{8}T\d{6}Z)/)[1];
    const version = yaml.match(/rsync_version=(\S+)/)[1];

    expect(await inVm("dpkg-query -W -f='${Version}' rsync")).toBe(version);
    const sources = (await inVm('grep -rh ^URIs: /etc/apt/sources.list.d/')).split('\n');
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source).toMatch(
        new RegExp(`^URIs: https://snapshot\\.debian\\.org/archive/[a-z-]+/${snapshot}$`),
      );
    }
    expect(await inVm('test -e /etc/apt/sources.list && echo present || echo none')).toBe('none');
    // Everything apt ever fetched, from the first boot on: the snapshot, and the
    // gVisor package that was downloaded and checked against its checksum.
    const fetched = (
      await inVm("sudo grep -E '^(Get|Hit):[0-9]+ ' /var/log/cloud-init-output.log")
    ).split('\n');
    expect(fetched.filter((line) => line.includes(`/${snapshot} `)).length).toBeGreaterThan(0);
    expect(
      fetched.filter(
        (line) => !line.includes(`/${snapshot} `) && !/^Get:\d+ \/root\/runsc\.deb /.test(line),
      ),
    ).toEqual([]);
  });

  it('runs no automatic APT job', async () => {
    const units = ['apt-daily.timer', 'apt-daily-upgrade.timer', 'unattended-upgrades.service'];
    const states = await inVm(`systemctl is-enabled ${units.join(' ')} || true`);
    expect(states.split('\n')).toEqual(units.map(() => 'masked'));
  });

  it('runs Docker with gVisor by default, no logs and no container network', async () => {
    const info = await engine.info();
    expect(info.Labels).toContain('io.proofwork.sandbox-vm=1');
    expect(info.DefaultRuntime).toBe('runsc');
    expect(info.LoggingDriver).toBe('none');
    expect(info.CgroupVersion).toBe('2');
    const daemon = JSON.parse(await inVm('cat /etc/docker/daemon.json'));
    expect(daemon).toMatchObject({ bridge: 'none', iptables: false, 'userland-proxy': false });
    expect(daemon.runtimes.runsc.runtimeArgs).toEqual(['--network=none']);
    expect(await inVm('runsc --version | head -1')).toBe('runsc version release-20261123.2');
  });
});

describe('what is left on the VM', () => {
  it('has no swap, so program memory is never written to disk', async () => {
    expect(await inVm('cat /proc/swaps | tail -n +2 | wc -l')).toBe('0');
  });

  it('keeps no volume, and only the sandbox networks Docker can’t remove', async () => {
    expect(await inVm('sudo find /var/lib/docker/volumes -mindepth 2 | wc -l')).toBe('0');
    const networks = await inVm('curl -s --unix-socket /var/run/docker.sock http://d/networks');
    expect(
      JSON.parse(networks)
        .map((n) => n.Name)
        .sort(),
    ).toEqual(['host', 'none']);
  });
});

describe('what the VM can reach', () => {
  let server;
  let port;
  beforeAll(async () => {
    // Stands for any service on the developer's machine, such as its MongoDB.
    server = http.createServer((_request, response) => response.end('HOST-REACHED'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const fetched = (url) => inVm(`curl -s -m 4 ${url} >/dev/null 2>&1; echo $?`);

  it('has a firewall that drops what the VM starts', async () => {
    const rules = await inVm('sudo nft list ruleset');
    expect(rules).toMatch(/chain output \{[^}]*policy drop;/);
    expect(rules).toMatch(/chain forward \{[^}]*policy drop;/);
    expect(await inVm('systemctl is-enabled nftables')).toBe('enabled');
  });

  it('can’t reach the host', async () => {
    const lan = Object.values(networkInterfaces())
      .flat()
      .filter((i) => i.family === 'IPv4' && !i.internal)
      .map((i) => i.address);
    for (const host of ['host.lima.internal', '192.168.5.2', '127.0.0.1', ...lan]) {
      expect(await fetched(`http://${host}:${port}/`), host).not.toBe('0');
    }
  });

  it('can’t reach the internet or resolve names', async () => {
    expect(await fetched('http://1.1.1.1/')).not.toBe('0');
    expect(await fetched('https://deb.debian.org/')).not.toBe('0');
    // A lookup may wait for answers that never come: give it ten seconds.
    const lookup = 'timeout 10 getent hosts example.com >/dev/null 2>&1';
    expect(await inVm(`if ${lookup}; then echo resolved; else echo none; fi`)).toBe('none');
  });
});
