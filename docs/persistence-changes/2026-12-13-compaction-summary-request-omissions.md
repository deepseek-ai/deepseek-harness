---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-13-compaction-summary-request-omissions

English | [中文](2026-12-13-compaction-summary-request-omissions.zh.md)

## Summary

Adds optional `omittedSeqs` and `toolResultLimits` to `compaction/summary`: the replaced nodes a summary request left out, and the character budgets its long tool results were cut to, when the request did not fit the summary model.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-13-compaction-summary-request-omissions
baseline: false
changes:
  - root: "event:compaction/summary"
    previous: "2026-09-16-session-format-v4"
    after: "4dcb5686a97c97b6461e7d1b0cace2672beffa19829779b2d1712b0cb54409b1"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: both properties are absent whenever the summary request carried the whole replaced range unchanged, which is every record written before this change. No reader derives messages, prices, or the surface from them; `shadowedRange`, `shadowedSeqs`, and the adjacent replacement keep their meaning, so an older reader that ignores the new properties replays the same surface. A reader that reconstructs the one-shot summary request uses them to rebuild the request that was sent; absence means the request carried every node in `shadowedSeqs` whole.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/compaction: 15 files, 347 tests passed, including the region transaction cases that assert both properties and a replay of the written log. pnpm run test:snapshot -t 'compact|model-switch|overflow|agent-instructions': 13 scenarios passed after the ACP image-compaction scenario's summary cap was lowered to fit its window.

<a id="dev-note"></a>
## Dev Note

None.
