---
kind: upgrade-guide
description: "`ctx.sessionProjectionCache.cachedPredecessorTitle(header)` 已移除；`ctx.sessionProjections.getProjectionsFromCache(header, keys, { acceptLowerFormatVersion: true })` 读取 header 的 Session 格式版本或更低版本写下的记录。"
---

# `sessionProjections.getProjectionsFromCache` 取代投影缓存上的 `cachedPredecessorTitle`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-session-projection-cache` 的 `ctx.sessionProjectionCache` 不再有 `cachedPredecessorTitle(header)`，它只提供生命周期匹配、且由更早 Session 格式写下的记录中的 `title` row。存储投影值的零 I/O 读取是 `@deepseek-ai/dsh-session-projection` 的 `ctx.sessionProjections.getProjectionsFromCache(header, keys?, options?)`：它对 `sessionData` 从缓存行解码出的存储状态运行各单元的 `view`，不运行转移函数、不打开日志。`options.acceptLowerFormatVersion` 默认为 `false`，与之前一样只接受 header 的 Session 格式版本写下的记录；`true` 也接受更低格式版本写下的记录，被选中的 key 经同样的版本与 schema 检查提供，而更高格式版本写下的记录永远不提供。调用方自行决定读取更低格式记录中的哪些 key；Session list 与 `list_session` 工具只读取 `title`，其文本在相邻格式 edge 之间保持不变。

调用或实现 `cachedPredecessorTitle` 的插件与测试替身受影响。`@deepseek-ai/dsh-client-ui-forge` 的 `forge-panel` 变更请求流不再要求该缓存：没有缓存时，未加载 Session 的绑定视为未知。

## 迁移

1. 把每处 `cache.cachedPredecessorTitle(header)` 替换为 `ctx.sessionProjections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })`；两者皆可时保持先读当前格式：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { SessionHeader } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-session-projection'

   declare const ctx: Context
   declare const header: SessionHeader

   const projections = ctx.sessionProjections
   const hints = projections.getProjectionsFromCache(header, ['title', 'sessionListMetadata'])
     ?? projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })
   ```

2. 在测试替身里删除 `sessionProjectionCache` 的 `cachedPredecessorTitle`，让 `sessionProjections.getProjectionsFromCache` 按其 `options` 参数应答。
3. 用 `pnpm run typecheck` 确认不再有 `cachedPredecessorTitle` 的调用方，并确认上一版本写下的存储的 Session 列表仍显示其标题。
