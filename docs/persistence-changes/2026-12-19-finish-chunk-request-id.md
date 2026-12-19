---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-19-finish-chunk-request-id

English | [中文](2026-12-19-finish-chunk-request-id.zh.md)

## Summary

Adds an optional `requestId` to the `finish` stream chunk embedded in `assistant/message` and `assistant/attempt`: the provider-issued identifier of a successful response, kept for diagnostics.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-19-finish-chunk-request-id
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "bad4a4e890f2797fe9d7ba88fefd7e1b1cb921cf1e9b89f788167dd9bed4c83f"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "2f83d814bc330fb2e6c2a907f7426c58d1f9031dc2da5443d87bba9b8ce1bc7b"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid; an absent `requestId` means the adapter reported no identifier. No reader derives behavior from the field: request assembly, replay, recovery, and projections do not read it. Older readers keep it as opaque data, because `expandAssistantStream` checks the keys of a raw `chunk` record and not the keys of the chunk inside it, and `BlockAssembler` reads only `reason` and `replayState` from a finish chunk. This change modifies neither reader. A failed response keeps its identifier in the existing `reason.failure.requestId`.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/llm/llm/tests/assistant-stream.spec.ts packages/llm/llm-deepseek/tests/adapter.spec.ts packages/session/session-persistence-jsonl/tests/jsonl.spec.ts: 285 tests passed. They include a finish chunk with `requestId` passing unchanged through `AssistantStreamAccumulator` and `expandAssistantStream`, a JSONL session whose `assistant/message` finish chunk keeps `requestId` when a restarted process reads it back, and an agent turn whose logged finish chunk carries the response header value.

<a id="dev-note"></a>
## Dev Note

None.
