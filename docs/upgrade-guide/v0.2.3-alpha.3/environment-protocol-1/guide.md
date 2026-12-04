---
kind: upgrade-guide
description: "The execution environment speaks wire protocol 1.0 and installs its SSH daemon at a path named by the protocol major, so a daemon of the integer protocol 3 is refused instead of replaced."
---

# Execution environment daemons speak protocol 1.0

English | [中文](guide.zh.md)

## Change

In 0.2.3-alpha.3, `@deepseek-ai/dsh-environment` identified its wire protocol with the single integer `3`, which both ends had to match, and [`@deepseek-ai/dsh-environment-ssh`](../../../../packages/experimental/environment-ssh/README.md) installed its daemon at remote `~/.cache/dsh/environment/daemon.js`.

After upgrading, the protocol is `{ major: 1, minor: 0 }` beside a capability list that protocol 1.0 leaves empty. The daemon artifact's first line carries both beside the package version and Node range, and the `auth` handshake exchanges them. The default remote path names the major, `~/.cache/dsh/environment/daemon-1.js`, so it never names the 0.2.3-alpha.3 file. An explicit `daemonPath` still overrides it.

The SSH provider reuses an installed daemon of the same major, replaces a same-release file with different bytes, and never replaces or downgrades a daemon of another protocol. A protocol 3 daemon at a `daemonPath` that a 0.2.3-alpha.3 Harness also uses is refused: the provider reports `ENVIRONMENT_DAEMON_UPGRADE_REQUIRED` naming the file, its version and protocol 3, leaves the file unchanged, and stops connecting to that environment until it is reloaded. At such a shared path, the 0.2.3-alpha.3 provider refuses the new daemon in turn with `ENVIRONMENT_SSH_DAEMON_INCOMPATIBLE`.

Affected: every `environment-ssh` registration, including the aliases `@deepseek-ai/dsh-environment-ssh-config` contributes. `@deepseek-ai/dsh-environment-local` starts the daemon of its own release and installs no file.

## Migration

1. Upgrade `dsh` on every machine that runs an SSH environment. With the default path, the next call installs `daemon-1.js`; nothing else is needed. On that first connection the destination, or failing that the Host, also fetches the pinned ripgrep from the npm registry; on a restricted network, set `npmRegistry` to a mirror that serves it.
2. On a host that reports `ENVIRONMENT_DAEMON_UPGRADE_REQUIRED` for a protocol 3 daemon, upgrade every Harness that uses that `daemonPath`, remove the protocol 3 file after inspection, and restart `dsh`; the next call installs the new daemon there. To keep a 0.2.3-alpha.3 Harness on that host, give each Harness a distinct `daemonPath` instead.
3. The former `~/.cache/dsh/environment/daemon.js` serves only 0.2.3-alpha.3 Harnesses; remove it after inspection once none connects to the host.
4. Confirm with `head -1 <daemonPath>` on the destination: the line shows `"protocol":{"major":1,"minor":0}` and `"capabilities":[]`, and the next call there succeeds without either code.
