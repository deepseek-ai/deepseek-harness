---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic no longer deducts the request output cap from its pressure trigger and defaults to thresholdRatio 0.9 and headroomTokens 32768; a trigger that leaves a summary request less than minSummaryTokens of output is a configuration error."
---

# `@deepseek-ai/dsh-compaction-basic` computes its pressure trigger without the output cap

English | [中文](guide.zh.md)

## Change

With `W` the routed model's context window and `O` the request's output cap, automatic compaction started at `floor(min(W × thresholdRatio, W − O − headroomTokens))`, with defaults `0.8` and `65536`.

It now starts at `floor(min(W × thresholdRatio, W − headroomTokens))`, with defaults `0.9` and `32768`. `O` is not deducted; a request whose input leaves less room than its output cap is sent with a lower cap. The default DeepSeek route, a 1,048,576-token window with a 256,000-token cap, compacts at 943,718 tokens instead of 727,040. Every composition that mounts the row compacts later, including one that sets `thresholdRatio` or `headroomTokens`.

Three rules changed with the formula:

- `maxTokens`, the summary output cap, follows a configured `headroomTokens` and otherwise defaults to `65536`.
- Unless `summarizationProvider` and `summarizationModel` are set, the trigger must leave a summary request `minSummaryTokens` of output: `min(maxTokens, room − margin)`, with `room = W − trigger` and `margin = min(32768, room ÷ 4)`, must reach it. Otherwise the step after the first request on that model logs `step compaction failed: compaction-basic: <provider>/<model> compacts at … tokens …` once and automatic compaction is skipped for it; a model switch to it fails with `MODEL_SWITCH_COMPACTION_FAILED`. A `headroomTokens` below `21846` that decides the trigger fails this check unless `maxTokens` or `minSummaryTokens` is at most three quarters of it.
- A window no larger than `O` is an error only under `retainTail: true` with `retainRatio`.

## Migration

1. To keep a route's previous trigger, add its output cap to `headroomTokens`, set `thresholdRatio: 0.8` where it was unset, and set `maxTokens` where it was unset, because the summary cap follows a configured headroom. For the default DeepSeek route:

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       thresholdRatio: 0.8
       headroomTokens: 321536
       maxTokens: 65536
   ```

   To adopt the new trigger, change nothing, or remove values that restated the previous defaults.

2. For each `modelPolicies` entry with a small `headroomTokens`, compare `ceil(minSummaryTokens × 4 ÷ 3)` with `W − trigger`; `minSummaryTokens` defaults to `min(16384, maxTokens)`. When the first is larger, raise `headroomTokens`, lower `thresholdRatio`, or lower `maxTokens` or `minSummaryTokens`:

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       modelPolicies:
         - provider: local
           model: small-context
           headroomTokens: 4096
           maxTokens: 2048
   ```

3. Run a session of at least two model requests on each configured model, because the check runs after the first request. The log has no `step compaction failed: compaction-basic:` warning, and a session that grows past the trigger records `compaction/start`.
