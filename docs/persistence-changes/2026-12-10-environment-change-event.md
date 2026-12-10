---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-10-environment-change-event

English | [中文](2026-12-10-environment-change-event.zh.md)

## Summary

Adds the `environment/change` event, which names by id the saved environment a Session follows.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-10-environment-change-event
baseline: false
changes:
  - root: "event:environment/change"
    previous: null
    after: "720aefd2d82ed70bd3a7093188afe277772270dfebdf9b7fe7d4b01403965fda"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The event is new and no stored record changes: `workspace-root/change` keeps its fields and their meaning. A Session whose log holds no `environment/change` follows no saved environment and has no other directory, which is how every earlier log reads. The event is required on read and is not marked ignorable. A reader that does not know the type refuses the log instead of dropping the record: by its source, which was not run for this record, release 0.2.3-alpha.4 rejects a log that holds an unknown event type in `validateStoredEvents`, so it does not open a Session whose log holds this event. The event carries only the environment id. The environment's directories stay in the `workspace` storage domain, and a reader that does not find the environment there gives the Session no other directory, which never widens what the Session may write.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/session/working-directory packages/session/session-environment packages/subagent/subagent/tests/working-directory.spec.ts: 95 tests passed, including replay of the record from the log and from a checkpoint plus the events after it, a Session without the event following none, a Session whose environment is no longer stored keeping the record without other directories, and a child Agent recording its parent's environment.

<a id="dev-note"></a>
## Dev Note

None.
