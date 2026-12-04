---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-24-session-auto-resume-source

English | [中文](2026-11-24-session-auto-resume-source.zh.md)

## Summary

Adds the `session-auto-resume` message source kind, which the optional Session auto-resume bundle writes on the continuation `user/message` it sends to a Session a Host restart interrupted.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-24-session-auto-resume-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-todo-reminder-source"
    after: "b8f729e11dc4e0da33168bd8a6a569ba2af6b864da5cdff4d2ab03526be8f8f1"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "ede5ea180c92635ba3c3ad8fd76010890d2c522c31feb85989cfcb627e1dc5c0"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-todo-reminder-source"
    after: "a3c91620852c66f92afc6110c00234c996db1f80a2c557c5bdc69e749511ae67"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "8cc318dca5ee446af47adc318b16300d559bf43b27563c484f1b9b8343799fa9"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid; no existing variant changes. MessageSource is merge-extensible and every reader falls through an unknown kind: model request reconstruction keeps the message as user input, and the Web Chat shows it as a generic Turn-trigger row titled “Execution requested”. An older reader therefore interprets a newer log safely, and a newer reader reads every older log unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/session-auto-resume: the Loader composition test resumes an interrupted Session through the production agent loop, and the model request carries the continuation message with source kind session-auto-resume.

<a id="dev-note"></a>
## Dev Note

None.
