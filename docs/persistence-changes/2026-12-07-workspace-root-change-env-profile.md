---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-07-workspace-root-change-env-profile

English | [中文](2026-12-07-workspace-root-change-env-profile.zh.md)

## Summary

Adds the optional `envProfile` object `{ id, additionalRoots }` to `workspace-root/change`, naming the saved environment the Session follows and the other directories copied from it.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-07-workspace-root-change-env-profile
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: "2026-12-07-workspace-root-change-host"
    after: "df600dc20dedc756b39156b2b9c4edf52fcfac07ade01d1778fd92c693cbb38f"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records carry no `envProfile` and keep their meaning: an event without it follows no saved environment and has no other directory. `cwd` and `host` keep their meaning in every event. Every event states the complete state, so the last event alone gives the directory, the tool environment, and the followed environment; the working-directory service is the only writer and repeats the two parts a write does not change. A reader that predates the field ignores it and sees a Session with one directory: it grants no write under the other directories and copies no change of the environment's directories, which never widens what the Session may write. When such a reader moves the Session or selects a tool environment, its event carries no `envProfile`, and a current reader then reads the Session as following none; at its next turn the Session follows the default environment of its workspace again when it started in that environment's main directory.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/session/working-directory packages/session/session-env-profile: 76 tests passed, including the record surviving a move and an execution host selection, an event without the field read as following none, and replay from the log and from a checkpoint plus the events after it.

<a id="dev-note"></a>
## Dev Note

None.
