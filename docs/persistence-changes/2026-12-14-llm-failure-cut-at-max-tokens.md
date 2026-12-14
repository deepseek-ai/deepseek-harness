---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-14-llm-failure-cut-at-max-tokens

English | [中文](2026-12-14-llm-failure-cut-at-max-tokens.zh.md)

## Summary

Adds optional `cutAtMaxTokens` to `LlmFailure`: the output cap at which a reply stopped when that cap had been lowered from the request's `maxTokens` to fit the context window. The type is embedded in `assistant/attempt`, `assistant/message`, `llm/retry`, and `turn/end`.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-14-llm-failure-cut-at-max-tokens
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-12-21-response-identifiers"
    after: "50b8134eec3b65e0ba2019dc3c6b1c7018ae741f279488a6dc6aded3d3db681c"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-12-21-response-identifiers"
    after: "c14c15d805ec007335af086462410230631e030b3b2f560f2780b83697e94fb9"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-12-21-response-identifiers"
    after: "0a42636a3ba23eefc2c4a86eb70bbfd2b47be11ca9db949628b29e3ccff8a929"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-12-21-response-identifiers"
    after: "0bce7a39beb36e75a3b335eafdb325dcdfe9a81824bc172d3d263f816a63ce7f"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: the property is absent in every failure written before this change and in every failure a provider reported. No reader derives messages, the surface, or a retry decision from a logged value; compaction-basic reads it only from the failure of the step that is running. An older reader that ignores it sees a failed attempt with the existing code `CONTEXT_WINDOW_EXCEEDED` and replays the same surface. Its `tokenUsage` total leaves out the cut attempt's usage, because it replaces a finished attempt's sample with the next attempt's; that total is display data and reaches no request.

<a id="verification"></a>
## Verification

vitest run on the compaction-basic loop and unit specs, both token-meter usage specs, and the llm service spec: 5 files, 393 tests passed, including the agent-loop case that asserts the logged failure with `cutAtMaxTokens` and the regenerated reply. pnpm run test:snapshot: 330 tests passed and 2 skipped, including the new `compaction-reply-cut` scenario whose recorded log holds the property.

<a id="dev-note"></a>
## Dev Note

None.
