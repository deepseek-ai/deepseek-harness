---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-21-response-identifiers

English | [中文](2026-12-21-response-identifiers.zh.md)

## Summary

Adds two optional diagnostic identifiers of a provider response: `requestId` and `traceId` on the `finish` stream chunk embedded in `assistant/message` and `assistant/attempt`, and `traceId` beside the existing `requestId` on `LlmFailure`, which `assistant/attempt`, `llm/retry`, and `turn/end` embed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-response-identifiers
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "23d537089d6cc315bd5ee0ee532a99072cb6a4f8728a7d4abead9e0e7e4880c1"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "a764f7e0d1ec4f5976d823f10586589b3333a58106895baab7b2df00a562b318"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-09-14-image-offload"
    after: "1855eaeee43a00e9b1a410e91a535e7ec29109ff18326a790afb60054effdfb1"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-09-16-session-format-v4"
    after: "ef3b6ebfc589a99b177cb7f396e4c71ebcb7387afb773699f65301713507e191"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. An absent identifier means the log did not record one: the response carried none, or the version that wrote the record did not record identifiers for that kind of response. Either identifier can appear without the other. No reader derives behavior from the fields: request assembly, replay, recovery, retry decisions, and projections do not read them. Older readers keep them as opaque data. `expandAssistantStream` checks the keys of a raw `chunk` record and not the keys of the chunk inside it, `BlockAssembler` reads only `reason` and `replayState` from a finish chunk, and no current-format reader checks the keys of a failure. An older `LlmError.fromFailure` drops an unknown `traceId` from the live error it raises and leaves the stored record unchanged. This change modifies none of those readers.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/llm/llm/tests/assistant-stream.spec.ts packages/llm/llm/tests/adapter-failure.spec.ts packages/llm/llm-deepseek/tests/adapter.spec.ts packages/session/session-persistence-jsonl/tests/jsonl.spec.ts: 295 tests passed. They include a finish chunk with both identifiers passing unchanged through `AssistantStreamAccumulator` and `expandAssistantStream`; a JSONL session whose `assistant/message` finish chunk, `assistant/attempt` failure, and `turn/end` failure keep both identifiers when a restarted process reads them back; and an agent turn whose logged finish chunk carries the two response header values.

<a id="dev-note"></a>
## Dev Note

None.
