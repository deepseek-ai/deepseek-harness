# Agent Note: GitLab hosts from glab sign-ins

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-09-forge-gitlab-signed-in-hosts.zh.md)

## Problem

The GitLab provider served only the hosts of its `hosts` setting. A user whose GitLab CLI was already signed in to a self-managed host had to type that host again on the provider's Plugins page before its merge request links and Git remotes were recognized (#10154).

## Decision

**The provider serves the hosts glab is signed in to.** forge-gitlab reads `glab auth status --all --output json` and serves the hosts the report lists as verified beside the configured ones, without writing them to the configuration. The report carries no token, and glab refuses a request to add one to it.

**Only the JSON report.** glab prints it from version 1.122.0. An older or missing glab gives no report, and the provider then serves its configured hosts as before.

**Admission and retention differ.** A host is admitted once glab verified its sign-in and leaves once glab stores no token for it or no longer lists it. glab verifies each host over the network, so a host that is unreachable during one read would otherwise stop being served, and nothing would read glab again for it: the panel probes readiness only on hosts a provider serves.

**Reads follow readiness probes.** The provider reads the report when it starts and after each readiness probe has answered. A probe is the application's question about the current sign-in state, and the Plugins page sends it when the page shows, when the window regains focus, and on request. The read starts after the probe because serving other hosts replaces the registered provider, which cancels its calls. `ForgeService.readiness` asks the successor when a provider is replaced during a probe, so a probe that overlaps a read does not fail.

**The page lists them without a removal.** The provider row's page shows the hosts a provider serves beyond its saved list, which it reads from `forgePanel.providerHosts`. Signing out with glab removes one.

## Alternatives considered

- **List the signed-in hosts for the user to add.** This was the first proposal. It keeps `hosts` the only source, and it still asks for a visit to the page and two clicks for a host the user already signed in to. The requester chose the automatic form.
- **Parse the text output of older glab versions.** Its `Logged in to` line has been stable, but it is text for a terminal and would be a second reader to maintain. The requester chose to leave older versions unchanged.
- **Read glab's configuration file.** Its path varies by system, and it holds tokens in plain text when the keyring is not used.
- **Write discovered hosts into `hosts`.** A host the user removes would return at the next read unless another setting recorded the removal, and a deployment that stores settings read-only could not take the write.
- **A setting that excludes a signed-in host.** No user has asked for one, and `glab auth logout` has the same effect.

## Consequences

- A host is served although no DSH setting names it: the provider reads merge requests on every host glab is signed in to, with glab's credentials. The provider's README states this.
- The provider starts one more `glab` process when it starts and after each readiness probe, and glab checks every host it knows during it.
- A test that mounts the provider with its defaults starts the machine's glab. The provider's plugin tests configure a command that does not exist, and the Web end-to-end launch gives glab an empty configuration directory.
- The GitHub provider still serves only its configured hosts. `gh auth status --json hosts` offers the same kind of report from gh 2.81.0.
