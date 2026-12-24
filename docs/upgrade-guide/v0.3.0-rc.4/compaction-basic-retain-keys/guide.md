---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic rejects compactionRetries, and by default quotes recent dialogue in the checkpoint instead of keeping a tail of original messages; retainTail selects the form."
---

# `@deepseek-ai/dsh-compaction-basic` quotes recent dialogue in the checkpoint and drops `compactionRetries`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-compaction-basic` kept the newest messages after the checkpoint as original messages. `retainRatio`, a fraction of the context window minus reserved output, or `retainTokens` sized that tail; setting both, or a tail at or above the pressure threshold, was an error. While pressure stayed above the threshold, compaction ran again up to `compactionRetries` more times.

Compaction now replaces all history through the last assistant message and its tool results with one checkpoint. Tool results that no assistant message has followed yet stay after it, with the assistant message that called them; overflow recovery replaces them too. After `</compacted-summary>`, a `<recent-messages>` block quotes the newest messages and tool steps as text: long tool arguments and results are cut in the middle, and tool calls whose result is an error, and reasoning, are left out. The new `quoteRatio`, a fraction of the whole context window with default `0.16`, and `quoteTokens`, default `32768`, both cap the quote, and the smaller applies.

The new `retainTail` key is `false` by default, which selects this form. `retainTail: true` keeps the newest messages after the checkpoint instead, sized by `retainRatio` or `retainTokens` as before and without a quote; the two keys have no effect otherwise. Under `retainTail` the kept messages start with the input that opens their oldest step, unless they hold only the unread tool results, and overflow recovery and `/compact` keep no tail. Each pressure check and model switch summarizes once, and `compactionRetries` is an unknown key that fails plugin load.

This affects deployments whose `cordis.yml`, patch, or overlay sets `compactionRetries`, `retainRatio`, or `retainTokens`, and code that reads the checkpoint text or expects original messages after the checkpoint. For TypeScript code, the package root no longer exports `ResolvedRetention`; `ResolvedConfig`, `ResolvedTargetPolicy`, and `ResolvedCompactSpec` drop `compactionRetries` and gain fields for new keys.

## Migration

1. Delete `compactionRetries` from the `@deepseek-ai/dsh-compaction-basic` row and from every `modelPolicies` entry. Otherwise plugin load fails with `BasicCompactionConfig: unknown key "compactionRetries"`.

2. Choose the retention form. To keep original messages after the checkpoint, add `retainTail: true`; an existing `retainRatio` or `retainTokens` then applies unchanged.

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       retainTail: true
       retainRatio: 0.16
   ```

   To quote instead, remove `retainRatio` and `retainTokens` and size the quote with `quoteRatio` and `quoteTokens`. `quoteTokens: 0` omits the quoted dialogue.

3. Update code that parses a `user/message` whose `source.kind` is `compact-checkpoint`: its first text block has a new preamble, and its last can hold a `<recent-messages>` block after `</compacted-summary>`.

4. In TypeScript, remove `ResolvedRetention` imports and `compactionRetries` reads, and set the new fields where code builds those types.

5. Start a session, run `/compact` after the first answer, and read the checkpoint message in the session log: it holds `<compacted-summary>`, followed, unless `retainTail` is `true`, by `<recent-messages>` when the quoted dialogue fits.
