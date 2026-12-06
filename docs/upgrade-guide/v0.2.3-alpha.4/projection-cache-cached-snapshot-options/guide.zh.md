---
kind: upgrade-guide
description: "`ctx.sessionProjectionCache.cachedPredecessorTitle(header)` 已移除；`cachedSnapshot(header, keys, { checkSchemaVersion: false })` 读取更早格式写下的记录。"
---

# 投影缓存上 `cachedSnapshot` 取代 `cachedPredecessorTitle`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-session-projection-cache` 的 `ctx.sessionProjectionCache` 不再有 `cachedPredecessorTitle(header)`，它只提供生命周期匹配、且由更早 Session 格式写下的记录中的 `title` row。取而代之，`cachedSnapshot(header, keys?, options?)` 接收第三个参数 `CachedSnapshotOptions`。`checkSchemaVersion` 默认为 `true`，与之前一样只接受 header 的 Session 格式写下的记录；`checkSchemaVersion: false` 只接受更早 Session 格式写下的记录，并拒绝 header 格式写下的记录，被选中的 key 经同样的版本与 schema 检查提供。调用方自行决定读取 predecessor 记录中的哪些 key；Session list 与 `list_session` 工具只读取 `title`，其文本在相邻格式 edge 之间保持不变。

调用或实现 `cachedPredecessorTitle` 的插件与测试替身受影响。`@deepseek-ai/dsh-client-ui-forge` 的 `forge-panel` 变更请求流不再要求该缓存：没有缓存时，未加载 Session 的绑定视为未知。

## 迁移

1. 把每处 `cache.cachedPredecessorTitle(header)` 替换为 `cache.cachedSnapshot(header, ['title'], { checkSchemaVersion: false })`；两者皆可时保持先读当前格式：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { SessionHeader } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-session-projection-cache'

   declare const ctx: Context
   declare const header: SessionHeader

   const cache = ctx.sessionProjectionCache
   const hints = cache.cachedSnapshot(header, ['title', 'sessionListMetadata'])
     ?? cache.cachedSnapshot(header, ['title'], { checkSchemaVersion: false })
   ```

2. 在 `sessionProjectionCache` 的测试替身里删除 `cachedPredecessorTitle`，让 `cachedSnapshot` 按其 `options` 参数应答。
3. 用 `pnpm run typecheck` 确认不再有 `cachedPredecessorTitle` 的调用方，并确认上一版本写下的存储的 Session 列表仍显示其标题。
