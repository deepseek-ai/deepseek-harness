---
kind: upgrade-guide
description: "Execution-host SSH connections now time out after 10 seconds unless the provider's connectTimeoutMs is set higher."
---

# SSH execution hosts time out connections after 10 seconds

English | [中文](guide.zh.md)

## Change

`exec-host-ssh` now passes `ConnectTimeout` to every SSH connection it starts. Its `connectTimeoutMs` setting defaults to 10000, so a destination whose SSH connection takes longer than 10 seconds to establish fails before the registry's 60-second open deadline. Such a destination connected previously, for example over a slow network or through a server that delays the initial SSH handshake. The provider's value takes precedence over a `ConnectTimeout` in the SSH configuration file. The registry's `connectTimeoutMs` still bounds the whole open, including Node and daemon setup.

## Migration

1. For an explicit SSH execution host, set `connectTimeoutMs` on the `exec-host-ssh` row in `$DSH_HOME/profiles/<profile>/cordis.patch.yml` to the milliseconds the slowest connection needs. For aliases contributed by `exec-host-ssh-config`, set `ssh.connectTimeoutMs` on that provider's row. Setting 60000 restores the former wait on an SSH connection attempt.
2. Remove any `ConnectTimeout` from the OpenSSH configuration file for that destination, or move its value to the provider setting; the provider's command-line option takes precedence.
3. Connect to the host again, for example by adding its folder or running a tool call there, and confirm that the connection opens. If it still times out, raise the value.
