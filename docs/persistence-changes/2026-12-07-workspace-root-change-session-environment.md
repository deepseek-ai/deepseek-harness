---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-07-workspace-root-change-session-environment

English | [中文](2026-12-07-workspace-root-change-session-environment.zh.md)

## Summary

Adds the optional `environment` object `{ id, additionalRoots }` to `workspace-root/change`, naming the saved environment the Session follows and the other directories copied from it. Release 0.2.3-alpha.4 used the member name for the selected execution host.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-07-workspace-root-change-session-environment
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: "2026-12-07-workspace-root-change-host"
    after: "957999a847320a22814634fa74afa876938c7459e749a067a3086bbddb45c1c7"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

An event without `environment` keeps its meaning: it follows no saved environment and has no other directory. `cwd` and `host` keep their meaning in every event. Every event states the complete state, so the last event alone gives the directory, the execution host, and the followed environment; the working-directory service is the only writer and repeats the two parts a write does not change. A reader that does not know the member ignores it and sees a Session with one directory: it grants no write under the other directories and copies no change of the environment's directories, which never widens what the Session may write. When such a reader moves the Session or selects an execution host, its event carries no `environment`, and a current reader then reads the Session as following none; at its next turn the Session follows the default environment of its workspace again when it started in that environment's main directory.

The member name was used before. Release 0.2.3-alpha.4 stored the selected execution host under `environment` as `{ id, cwd }`, and `2026-12-07-workspace-root-change-host` moved that selection to `host`. The two values are told apart by their members: a saved environment always carries `additionalRoots`, and the earlier value never does. The declared type keeps the earlier value as a second member of the union; no writer produces it. A current reader takes an event whose `environment` lacks `additionalRoots` as recording neither a saved environment nor a host, which is how it read that event before this change.

Release 0.2.3-alpha.4 does not tell the values apart. By its source, which was not run for this record, its `workingDirectoryEnvironment` projection folds the new value into `{ id, cwd: undefined }`, the view schema of that projection rejects this state when the projections of the Session are published, and its instruction and skill discovery read the Session as working on a remote host. That release is therefore not expected to open a Session that a current writer created in a workspace. Staying on the same version accepts this limitation, by the author's decision: the execution host selection of that release belonged to an experimental plugin outside the default composition and without a user interface, the release was used for internal testing, and returning to it already requires restoring the `workspace` storage domain. Releases before 0.2.3-alpha.4 do not know the member and ignore it.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/session/working-directory packages/session/session-environment: 76 tests passed, including the record surviving a move and an execution host selection, an event without the field read as following none, and replay from the log and from a checkpoint plus the events after it.

<a id="dev-note"></a>
## Dev Note

None.
