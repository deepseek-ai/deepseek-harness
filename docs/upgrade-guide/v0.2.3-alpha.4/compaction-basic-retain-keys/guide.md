---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic rejects compactionRetries, and its retainRatio and retainTokens cap the dialogue a checkpoint quotes instead of sizing a tail of original messages."
---

# `@deepseek-ai/dsh-compaction-basic` quotes recent dialogue in the checkpoint and drops `compactionRetries`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-compaction-basic` kept the newest messages after the checkpoint as original messages. `retainRatio`, a fraction of the context window minus reserved output, or `retainTokens` sized that tail; setting both, or a tail at or above the pressure threshold, was an error. While pressure stayed above the threshold, compaction ran again up to `compactionRetries` more times.

Compaction now replaces all history through the last assistant message and its tool results with one checkpoint. The checkpoint quotes the newest user and assistant messages as text in a `<recent-messages>` block ahead of `<compacted-summary>`; tool calls, tool results, and reasoning are not quoted. `retainRatio`, now a fraction of the whole context window with default `0.16`, and `retainTokens`, default `32768`, both cap the quote, and the smaller applies. Each pressure check and model switch summarizes once, and `compactionRetries` is an unknown key that fails plugin load.

This affects deployments whose `cordis.yml`, patch, or overlay sets one of the three keys, and code that reads the checkpoint text or expects original messages after the checkpoint.

## Migration

1. Delete `compactionRetries` from the `@deepseek-ai/dsh-compaction-basic` row and from every `modelPolicies` entry. Otherwise plugin load fails with `BasicCompactionConfig: unknown key "compactionRetries"`.

2. Review `retainRatio` and `retainTokens`. A configuration that sets one key is also capped by the default of the other, so set both to quote more than `min(32768, floor(contextWindow × 0.16))` tokens. `retainTokens: 0` omits the quoted dialogue.

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       retainRatio: 0.25
       retainTokens: 65536
   ```

3. Update code that parses a `user/message` whose `source.kind` is `compact-checkpoint`: its first text block has a new preamble and can hold a `<recent-messages>` block before `<compacted-summary>`.

4. Start a session, run `/compact` after the first answer, and read the checkpoint message in the session log: it holds `<compacted-summary>`, preceded by `<recent-messages>` when the quoted dialogue fits.
