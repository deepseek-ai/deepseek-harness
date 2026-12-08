---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-07-workspace-root-change-host

English | [中文](2026-12-07-workspace-root-change-host.zh.md)

## Summary

Renames the optional `environment` object `{ id, cwd }` on `workspace-root/change` to `host` as part of renaming tool execution environments to execution hosts.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-07-workspace-root-change-host
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: "2026-11-27-workspace-root-change-environment"
    after: "69b86a5b3408653d362631ec0e491e4047e8021d15725144721be907e8c320c2"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Breaking rename for the experimental execution-host plugin. `cwd` remains the Session's local working directory in every event, so readers that read only `cwd` keep reading a local path unchanged. New readers ignore the retired `environment` property and treat an event carrying only `environment` (and no `host`) as targeting the local host; older readers ignore the new `host` property and treat a selection event as a move to the unchanged local directory. Start a new Session or reselect the execution host after upgrading.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/tool-exec-host packages/session/working-directory: all tests passed, including selection replay from the log, from a checkpoint plus its suffix, and in a fork, and a working-directory test confirming an event with `host` preserves the local directory.

<a id="dev-note"></a>
## Dev Note

None.
