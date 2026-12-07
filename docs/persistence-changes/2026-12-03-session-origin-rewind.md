---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-session-origin-rewind

English | [中文](2026-12-03-session-origin-rewind.zh.md)

## Summary

Adds the `rewind` Session origin: a child that takes its source's place after a retracted message.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-session-origin-rewind
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-11-20-side-session-origin"
    after: "4fe7052c7eb901c4ea3ac607088bba874a6521c73150e59666aa78ee14246f62"
    decision: same-version
  - root: "SessionHeader"
    previous: "2026-11-20-side-session-origin"
    after: "41f2693ae216fdad8259fc0752d88d462a2d2de6f445fcf3694f6f8596d9b2c3"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: `subagent` and `side` keep their meaning, and only the rewind plugin writes `rewind`, on a child whose `parentSession` names the source. A reader of this build lists such a child as an ordinary Session; the source it names is archived by the rewind. An earlier build refuses a header carrying the value, as its format v4 validation admits only `subagent` and `side`, so it cannot misread the child; the frozen v2 header codec never sees the value because the v4 codec splits it off as it splits `side`.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/session/session-format-v3-to-v4 packages/session/session-persistence-jsonl/tests/jsonl.spec.ts packages/session/session-persistence-sqlite/tests/codec.spec.ts packages/core/session-store/tests/session.spec.ts packages/core/session packages/experimental/client-ui-rewind: the v4 round trip, the jsonl and sqlite header codecs, the Session store, and the rewind cases passed.

<a id="dev-note"></a>
## Dev Note

None.
