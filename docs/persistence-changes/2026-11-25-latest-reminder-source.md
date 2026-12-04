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
    previous: "2026-11-24-session-auto-resume-source"
    after: "bbaf3b547acc57b787877577452902595597d28b2ca824c5efdbe2a3378143ce"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "25e87e1ff1fa7068e6cee2eeb4ad2ed7b11d3b3b6dd37995642069e7118c5905"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-session-auto-resume-source"
    after: "72bf31bd7313c210b3a33cfcb67eaebc912d6657c828adf841a8e3d5bdb3f825"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "a0a395e3c04af9f7587cfeb37edfaa8a3ec83fd8d61b16b23adaf066557d9409"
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
