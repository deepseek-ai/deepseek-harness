---
kind: upgrade-guide
description: "投影单元的 `apply` 抛错时停在它已接受的事件处，不再让读取与驱动失败；`ProjectionSnapshot` 通过新增的 `meta` 与 `error` 字段报告它。"
---

# 投影读取报告停止的单元，而不是抛错

[English](guide.md) | 中文

## 变更

此前 `ctx.sessionProjections` 让单元 `apply` 的异常直接逃逸：驱动在每个事件上记录它，`snapshot`、`snapshotData`、`restore` 与 `hydrate` 抛出它，持久缓存则在任一行失败时重算所有单元。

现在 `apply` 抛错的单元在该 Session 上停在它已接受的前缀处：状态与水位停在最后一个被接受的事件，后续事件不再到达它，其它单元照常驱动与发布。驱动自己遇到这个停止时只警告一次。

`ProjectionSnapshot` 新增两个字段。`meta: Record<key, ProjectionStateMeta>` 覆盖本次读取折叠或解码的每个 key（不传选择时也包含 host-only key），含 `seq`、`stateVersion`、`registered` 与 `error`。`error?: unknown` 是 `values` 里第一个停止 key 抛出的值；host-only key 的停止只出现在 `meta`。注册表与缓存的每个读取都填充它们；停止 key 的值是它已接受前缀的视图。缓存只凭 header 的读取（`cachedSnapshot`）返回的是存储行，行里没有停止信息：其 `meta[key].error` 恒为 `false`，停止的单元按行存储的前缀提供。

`handle.stateOf(session)`、`readerFor(session)()` 与已废弃的 `stateOf(session, key)` 仍抛出该值。检查点行把停止的单元保留在它停住的 seq；之后从该行折叠会停在同一个事件。在完整日志上，`restore` 与 `hydrate` 逐 key 丢弃被单元 `stateSchema` 拒绝或折不过去的行，并从 `init` 重算该 key；`hydratePrepared` 不再在一行失败时重试所有单元。

受影响方：这些读取的调用方与检查点的读取方。

## 迁移

1. 凡是 `snapshot`、`snapshotData`、`restore`、`hydrate` 或缓存读取在任一单元失败时仍须失败的地方，在调用后重新抛出该字段：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { Session } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-session-projection'

   declare const ctx: Context
   declare const session: Session

   const snapshot = ctx.sessionProjections.snapshot(session)
   if ('error' in snapshot) throw snapshot.error
   ```

   提供部分值的读取方改为在会折叠日志的读取上查看 `snapshot.meta[key].error`；缓存读取不报告停止。

2. 对 snapshot 的整对象断言（`toEqual({ asOfSeq, values })`）补上 `meta`；显式复制 `asOfSeq` 与 `values` 的 wire 载荷无需改动。
3. 验证方法：注册一个在某个事件上抛错的 `apply` 单元：`snapshot(session).error` 持有抛出的值，`meta[key].error` 为 `true`，其它 key 继续更新，`checkpoint(session)` 中该 key 的行停在抛错前的 seq。
