---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-27-persistent-shell-reset

English | [中文](2026-11-27-persistent-shell-reset.zh.md)

## Summary

Adds persistent-bash-reset and persistent-pwsh-reset as sources for shell state-loss reminders.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-persistent-shell-reset
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-19-plugin-reference-source"
    after: "2829e907ed45d6753cd28e7777f55cbd848e684a6392a4a9d3043862031e9584"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-19-plugin-reference-source"
    after: "989e4d667f668d91fffce859793af2b5bce189ebca85618b8e4100ca60f01fdd"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-19-plugin-reference-source"
    after: "e042c5a50337c398312b1a827f1dde3f5eaf0ee586aa9f5d9e7140a5f98f840b"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-19-plugin-reference-source"
    after: "619a6249d48fa2429f18c9d2d0fda024029826b719b362c747bbb49aeb7fa30a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The V4 user message still contains text blocks and a nonempty source kind. Earlier V4 readers preserve unknown producer kinds and deliver the text. Current readers accept prior logs without these reminders. PTC continues to use ptc-mode.

<a id="verification"></a>
## Verification

The cold-resume and fork test in agent-loop/tests/resume.spec.ts checks the source kinds and text reaching the model through the JSONL-backed Agent loop.

<a id="dev-note"></a>
## Dev Note

None.
