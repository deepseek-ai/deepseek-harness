---
description: "Contribute one execution host reached through OpenSSH with strict host-key checking."
kind: "package-reference"
---

# @deepseek-ai/dsh-exec-host-ssh

English | [中文](README.zh.md)

## Summary

Run execution-host functions and copy files to or from a machine reachable through OpenSSH. Use your SSH configuration for users, keys, proxies and jump hosts. The provider installs a missing execution daemon and replaces older daemons that lack required capabilities. Unknown host keys require a pinned fingerprint or human confirmation; changed keys fail. The package is experimental and is composed explicitly.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Install `ssh` and `ssh-keygen` locally and mount this provider beside the registry. The destination needs an SSH server, not a preinstalled Node: the provider uses a compatible Node and `rg` already on the destination's `PATH`, and installs only what is missing. Linux and macOS use a POSIX shell; native Windows uses Windows PowerShell through OpenSSH. The provider prepares the daemon on first use and defaults to `~/.cache/dsh/daemon/daemon-1.js` in the SSH user's home. Set `daemonPath` to a destination-native absolute path to override it.

```yaml
- name: '@deepseek-ai/dsh-exec-host'
- name: '@deepseek-ai/dsh-exec-host-ssh'
  config:
    handle: ssh-build
    displayName: Build machine
    host: build-box
```

| Field | Default | Meaning |
|---|---|---|
| `handle` | `ssh-` followed by `host` | Opaque stable registry identifier |
| `displayName` | `host` | User-facing label; it may repeat |
| `host` | required | OpenSSH destination or alias |
| `daemonPath` | Remote `~/.cache/dsh/daemon/daemon-<protocol major>.js` | Optional absolute destination path; a missing daemon, and one that predates a required capability, is installed automatically |
| `node` | Omitted | Use this already installed destination executable; when omitted, the provider uses a compatible Node on the destination's `PATH`, else managed Node |
| `bootstrap.node.version` | `24.22.3` | Exact version of managed Node, including a local override |
| `bootstrap.node.sources` | `https://nodejs.org/dist`, `https://npmmirror.com/mirrors/node` | HTTPS distribution bases; the first supplies checksums for non-default releases |
| `bootstrap.node.file` | Omitted | Local path to a trusted, unpacked Node executable for the destination; do not combine with `node` |
| `bootstrap.node.downloadTimeoutMs` | 12000 | Separate download budget for the destination and the host |
| `configFile` | OpenSSH search | Configuration passed with `-F` to every SSH operation |
| `connectTimeoutMs` | 10000 | Time in milliseconds for each OpenSSH connection attempt, passed as OpenSSH's `ConnectTimeout`; rounded up to whole seconds |
| `hostKeys` | `[]` | Verified `SHA256:` fingerprints accepted for unknown hosts |
| `knownHostsFile` | `$DSH_HOME/state/exec-host-ssh/known_hosts` | File receiving explicitly trusted keys |
| `ssh`, `sshKeygen` | `ssh`, `ssh-keygen` | Executable argv prefixes without options |
| `scp` | `[]` | `scp` argv prefix without options, such as `['scp']`, which copies files with OpenSSH `scp`; when empty, copies go through the daemon |
| `killGraceMs` | 2000 | Grace before forcibly terminating SSH processes |
| `maxOutputBytes` | 64 KiB | Retained helper output and SSH stderr |
| `bootstrap.ripgrep.sources` | `['https://registry.npmjs.org']` | HTTP(S) npm registry bases for the pinned ripgrep tarball, tried in order |
| `bootstrap.ripgrep.file` | Omitted | Local path to the unpacked ripgrep executable that matches the pinned build for the destination |
| `bootstrap.ripgrep.downloadTimeoutMs` | 10000 | Time one ripgrep tarball download may take |
| `bootstrap.ripgrep.setupTimeoutMs` | 20000 | Time the whole ripgrep setup may take, covering every download attempt, verification, upload and installation; keep it below the registry's `connectTimeoutMs` |
| `bootstrap.downloadStallTimeoutMs` | 5000 | Bound on a Node source or checksum probe, on the version report of the `rg` on the destination's `PATH`, and on time without data during a ripgrep download |

The [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-exec-host-ssh) owns the exhaustive field reference. Set a distinct handle when separate registrations would otherwise collide. Display names never select an execution host.

### Connection progress

While a connection opens, the provider reports that it entered the `connect`, `platform`, `node`, `daemon` and `ripgrep` stages, and diagnostic log lines, through the [open's progress reporter](../exec-host/README.md#registry-and-execution). The registry adds the `start` stage. Logs name the resolved SSH destination, the platform and version, the Node and `rg` used from the destination's `PATH`, the cache hit or the download and upload path, the installed paths, and the failure cause; they contain no credentials. Cancelling the opening call aborts the running SSH commands once no other call waits for the same open. A nonfatal ripgrep failure logs a warning while the connection still succeeds, and a later open on the same provider logs that it skips ripgrep setup and omits the stage.

Each SSH connection attempt, including the host-key fetch of an unknown host and an SCP copy, is limited by `connectTimeoutMs`, 10 seconds by default. The provider passes the value to OpenSSH as `ConnectTimeout`, which OpenSSH documents to cover connecting and the initial protocol handshake and key exchange, and rounds a partial second up. The provider's option takes precedence over `ConnectTimeout` in the SSH configuration file. This limit applies to connecting: the registry's `connectTimeoutMs` separately bounds the whole open, including bootstrap transfers, and neither deadline includes waiting for a person to confirm an unknown host key. Commands on an open connection have no such limit.

### Host keys

Each open reads effective destination settings with `ssh -G`. Existing keys in the configured known-hosts files are checked with `StrictHostKeyChecking=yes`. A changed key is never re-trusted automatically.

For an unknown host, OpenSSH fetches the offered key through the user's configured proxy or jump host, records it in a temporary file under `accept-new`, and stops before authenticating. The provider accepts it only when its fingerprint is pinned in `hostKeys`, or the run's `confirm` callback obtains agreement after the person verifies the fingerprints on the destination. The question carries the host name, the port and each key's type and fingerprint for a client to render, and `detail`, the same facts as English text. Accepted keys are appended to `knownHostsFile`; the user's own known-hosts files are unchanged. Otherwise `SshHostKeyUntrustedError` reports `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED` and the fingerprints to verify.

### File copies over SSH

By default the [host file-copy API](../exec-host/README.md#copy-one-file) copies through the execution daemon, over a connection that the registry keeps for later copies. Set `scp: ['scp']` to copy with OpenSSH `scp` in SFTP mode instead, without starting a daemon. This requires a local `scp` that supports SFTP mode and an SSH server that offers SFTP. The provider uses the same SSH destination and strict host-key checks as it does for runs, and opens a new SSH connection for every copy. For an unknown host, pin its fingerprint or pass a `confirm` callback to the copy.

With `scp` set, the copy still goes through the daemon when the `scp` executable is missing, `ssh` has extra prefix arguments, the host or path syntax is unsupported by the direct copy, or the requested limit is below 128 bytes per second. A failed `scp` attempt is not retried through the daemon. When the caller passes `onProgress`, the provider runs `scp -vvv` and counts the SFTP write acknowledgements of an upload, or the received byte ranges of a download, from its debug output. That wording can differ between OpenSSH versions: an unrecognized line reports nothing, the copy continues, and its result comes only from the exit status of `scp`. Direct copies use SSH compression when requested and round the limit down to whole kibibits per second. Binary bootstrap does not use this copy API.

<a id="binary-bootstrap"></a>
### Binary bootstrap

The provider installs an executable only when the destination's `PATH` supplies no usable one: a `node` whose version satisfies the daemon's engine range, and an `rg` that reports ripgrep 14.0.0 or later. It uses a found executable where it is and applies none of that executable's `bootstrap` settings, including `file`; a `bootstrap.node.version` outside the daemon's engine range still fails the connection. The `PATH` is the one a non-interactive SSH command receives, which usually lacks directories that only an interactive shell's startup files add; set `node` to name a Node executable outside it.

Configure managed Node and ripgrep under `bootstrap.node` and `bootstrap.ripgrep`. For an offline installation, set `file` for each executable you want to supply. Use a local absolute path or a path starting with `~/`. If there is no matching cache entry, a supplied file is uploaded without contacting download sources. On a cache miss without a supplied file, the provider tries downloading on the destination first. If that fails and SSH still works, it downloads on this host and uploads over SSH stdin. No daemon or SFTP is required to upload.

<a id="node-runtime"></a>
### Node runtime

After SSH host verification, the provider detects the destination OS and architecture and asks the `node` on the destination's `PATH` for its version. When that version satisfies the daemon's engine range (`^24.22.3 || >=26.13.1`), the provider starts the daemon with that executable and neither downloads nor installs Node. Otherwise it reuses a verified executable in the SSH user's `~/.cache/dsh/daemon/node/`. On a cache miss it probes the configured sources from the destination and downloads there first. If that fails, the host probes and downloads the same target build, checks its SHA-256, and sends the bytes over SSH stdin. A stalled source gives way to the next one while time remains in the phase. The destination uses curl's low-speed check; the host measures time since the last payload bytes. A progressing download can use the remaining phase budget. This works without an installed daemon or SFTP. Both paths verify the payload before running it and publish only a complete executable.

The default release uses pinned Node SHA-256 checksums for macOS x64/ARM64, Windows x64/ARM64, and Linux x64 (glibc or musl), ARM64 (glibc), ppc64le, and s390x. For another release, use an exact version compatible with the daemon (`^24.22.3 || >=26.13.1`). The first configured HTTPS source is trusted to supply its `SHASUMS256.txt`; other sources supply only the matching bytes. If the provider recognizes the target but there is no compatible archive, set `bootstrap.node.file` to a trusted unpacked Node executable for that target and version. A target without a managed build that can run POSIX shell commands or Windows PowerShell, such as another Unix, connects with a compatible Node on its `PATH`; otherwise set `node` to an already installed remote executable. Do not combine `bootstrap.node.file` with `node`.

On macOS and Linux, the remote download uses `curl`, and the installer needs `tar` for archives and `sha256sum` or `shasum` for checksums. Native Windows needs Windows PowerShell; remote downloading also needs `curl.exe` 8.4 or newer to enforce the download size limit. The registry's `connectTimeoutMs` defaults to 60 seconds and covers Node acquisition, SSH upload, daemon installation, and optional ripgrep installation together. Increase it for slower transfers or a larger `bootstrap.node.downloadTimeoutMs`; connection setup uses the provider's `connectTimeoutMs` instead.

### Daemon bootstrap

The provider checks that the selected Node executable meets the daemon's engine range and provides the required built-in modules. It reads the standalone bundle from the installed `@deepseek-ai/dsh-exec-host/daemon.js` export. A daemon file's first line (its banner) states the package version, protocol `{ major, minor }`, capabilities, and Node engine range. The provider reads the banner and checks the file's SHA-256 before reuse without executing the file.

An installed daemon is reused, without rewriting it, when its protocol major equals the bundle's and its capabilities cover every capability the bundle requires, whatever its release. A different patch version, a newer minor and an identical release stay untouched, so one destination serves Harness releases of the same major and a rolled-back Harness keeps working. A same-release file with different bytes is replaced, because the local build differs. A daemon that lacks a required capability is replaced when it comes from an older release.

If the daemon is absent, or an older one must be replaced, the provider sends the bundle over SSH stdin to remote Node. Node validates the upload digest in a private random temporary file and acquires a directory lock before publication. It rechecks the destination, creates an absent target with an exclusive hard link, or atomically replaces the file it inspected. A changed destination must match the requested bundle or installation fails. A busy lock reports an error and requires retry after the other installer finishes. Bootstrap requires no `scp`, SFTP, `cat` or `mv`.

If the remote installer is killed, a private random `<daemonPath>.upload-*` file or `<daemonPath>.install-lock` directory may remain. The installer never publishes a partially written daemon at the final path. Inspect leftovers and remove them manually only when no installer is using them.

The provider never replaces a daemon of another protocol major, nor a newer daemon that lacks a required capability. It reports `EXEC_HOST_DAEMON_UPGRADE_REQUIRED` naming both versions and protocols, the missing capabilities, the absolute daemon path and the side to upgrade, then stops opening connections for that execution host until the provider reloads; later runs fail with the same report instead of repeating the SSH round trips. Neither case downgrades a file, and no connection mixes protocols. A daemon whose banner names a single-integer protocol, such as the protocol 3 daemon that release 0.2.3-alpha.3 installs at `~/.cache/dsh/environment/daemon.js`, is refused the same way, naming its version and protocol; the default path never names such a file, so only a `daemonPath` shared with that release reaches it. A file that is not a regular file, a symlink, an unreadable or unrecognized banner, or a version that cannot be ordered against the bundle fails with `EXEC_HOST_SSH_DAEMON_INCOMPATIBLE` and is left unchanged. `SshExecHostError` also reports `EXEC_HOST_SSH_NODE_NOT_FOUND`, `EXEC_HOST_SSH_NODE_UNSUPPORTED`, `EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED`, `EXEC_HOST_SSH_DEPENDENCY_MISSING`, or `EXEC_HOST_SSH_BOOTSTRAP_FAILED`, with the missing prerequisite or corrective action.

### ripgrep

The `glob` and `grep` tools run ripgrep on the destination. While it inspects the daemon file, the provider runs the first executable `rg` in the destination's `PATH` with `--version`, for at most `bootstrap.downloadStallTimeoutMs`. When it reports ripgrep 14.0.0 or later, the provider starts the daemon with `--ripgrep` naming that executable and installs nothing; earlier releases print `--files` results unsorted under `--sort`, and `glob` returns paths in the order ripgrep prints them. Otherwise, once the daemon is in place, the provider installs ripgrep from the `@vscode/ripgrep` release that local search runs, beside the daemon at `rg-<version>-<platform>-<arch>`, where the platform and architecture are those of the destination's Node, and starts the daemon with `--ripgrep` naming that file. The source pins, for every Linux and macOS package of that release, the version, the tarball integrity and the SHA-256 digest of its `package/bin/rg`. A regular file at that path whose digest matches is reused, so later connections download nothing; a file with another digest is replaced.

On a cache miss, downloads try the configured npm registries in order and verify the tarball's `sha512` integrity and the extracted executable's SHA-256. Each tarball is limited to 64 MiB. An offline `bootstrap.ripgrep.file` must match the same pinned executable digest or installation fails without trying the network. The remote installer checks the digest before publishing, then renames a private `rg-*.upload-*` file into place with mode 0755. This replaces a symlink at the destination, never follows it, and can leave only the private temporary file if the installer is killed before publication.

If ripgrep cannot be set up within `bootstrap.ripgrep.setupTimeoutMs`, or installation fails for another reason, the daemon starts without `--ripgrep`. The provider logs the cause, and `glob` and `grep` fail there with `SEARCH_FAILED`. Later connections skip the ripgrep lookup and installation until the provider reloads.

### Independent execution hosts

Each new channel starts its own remote daemon process, including channels to the same destination. The registry reuses a live channel for the same registration. Handles identify registry entries and do not select remote resident instances. Removing the provider removes its registry contribution and closes its channel.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The provider contributes metadata and a transport; it implements no function-execution protocol. After trust checks and daemon bootstrap, SSH launches the bundled daemon in module mode with `serve --stdio`, and `--ripgrep` when ripgrep is installed, on the destination. The registry authenticates that channel before running functions over its common peer. The transport owns the SSH process and closes it when the registry releases the channel. Standard input and output carry frames; exit status and retained stderr explain connection termination. SSH config discovery composes this same plugin for each selected alias.

| File | Owns |
|---|---|
| [`src/index.ts`](src/index.ts) | Configuration, registry contribution, trust decisions and SSH connection |
| [`src/bootstrap/daemon.ts`](src/bootstrap/daemon.ts) | Remote prerequisites, daemon protocol and capability reconciliation, the lookup of `rg` on `PATH`, and atomic installation of the daemon and ripgrep |
| [`src/bootstrap/ripgrep.ts`](src/bootstrap/ripgrep.ts) | The ripgrep tarball download, verification and extraction the destination and this host share |
| [`src/openssh.ts`](src/openssh.ts) | Effective settings, host-key verification and command launch |
| [`src/bootstrap/node-runtime.ts`](src/bootstrap/node-runtime.ts), [`src/bootstrap/runtime-platform.ts`](src/bootstrap/runtime-platform.ts), [`src/bootstrap/node-installer-posix.ts`](src/bootstrap/node-installer-posix.ts), [`src/bootstrap/node-installer-windows.ts`](src/bootstrap/node-installer-windows.ts) | Select releases and sources, bound each mirror attempt, detect the destination and the Node on its `PATH`, and pass each operation as arguments to a static POSIX or PowerShell installer |
| [`src/bootstrap/binary-install.ts`](src/bootstrap/binary-install.ts) | Installation from the destination with a host download and upload fallback, and bounded local file reads shared by both installers |
| [`src/progress.ts`](src/progress.ts) | The reporter that discards progress, the default of a setup phase that runs outside an opening connection, as a file copy's does |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Execution host registry](../exec-host/README.md) — execution and lifecycle semantics.
- [SSH configuration provider](../exec-host-ssh-config/README.md) — multiple aliases using this provider.
- [Local provider](../exec-host-local/README.md) — managed local execution.
- [SSH provider family](../../ssh/README.md) — Session-wide filesystem and subprocess services.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through execution-host runs made by tools; those tools own schemas and rendered results. This provider adds no prompt section, model tool or Session event.

#### KV Cache effect

None; this package neither assembles nor sends model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The SSH user needs write access to its cache and configured daemon directory. A daemon of another protocol major, a newer daemon that lacks a required capability, and an unrecognized file require human review; they are never replaced automatically.
- Native Windows supports the daemon with Windows `cmd.exe` or PowerShell as the OpenSSH login shell. This does not add remote Bash, ripgrep, or confined command execution support on Windows.
- Each open starts an SSH process and a fresh remote daemon. OpenSSH `ControlMaster` settings govern underlying connection sharing. Closing SSH ends remote functions only once the remote daemon observes its closed input; this provider supplies no remote process supervisor.
- Remote login output on stdout corrupts the protocol channel.
- Trust records are managed through `knownHostsFile`; there is no dedicated trust-settings page.
- No setting makes the provider install managed Node or the pinned ripgrep on a destination whose `PATH` supplies a usable one; `node` selects another Node executable there.
- The destination's ripgrep download ignores proxy environment variables unless Node starts with `NODE_USE_ENV_PROXY`. A destination that reaches the npm registry only through a proxy can use the host-side ripgrep download.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Composition tests replace OpenSSH tools with `tests/fixtures/fake-openssh.ts` while running the real stdio execution daemon. They verify trust decisions, configuration and connection reuse without contacting user hosts.

</details>
