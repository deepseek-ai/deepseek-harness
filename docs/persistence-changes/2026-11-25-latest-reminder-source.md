---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-25-latest-reminder-source

English | [中文](2026-11-25-latest-reminder-source.zh.md)

## Summary

Records the date, weekday, platform, and language line that the chat preset appends behind user input.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-25-latest-reminder-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-todo-reminder-source"
    after: "8055018644a3853f2115e89ccccfbdd6f88d53554b57f007a3b49c01259a67f3"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "ba6a170735e4549cd4b3eaf24d2cc880dc6a348e92e3cc92424d226240248412"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-todo-reminder-source"
    after: "9555c79d979cf92849aa1cf6912e43b9acea57856da28b0c9a4bc49ea9178848"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "be0aa8574d33858140672d97710985b4f6e9fac98cc7b58e5768f8a683263657"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The latest-reminder source adds a discriminator variant without changing existing message payloads. Released V4 readers preserve unknown producer source metadata and message content; current readers continue to accept existing sources. The line is advisory user-role context in the snapshot form that time-context already uses, not a new control event, so the Session format version remains unchanged.

<a id="verification"></a>
## Verification

The latest-reminder unit and headless Loader tests cover the recorded source and text: 14 unit tests and 1 composition test passed. The chat-preset Web snapshot replays a Session that holds one such record: 3 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
