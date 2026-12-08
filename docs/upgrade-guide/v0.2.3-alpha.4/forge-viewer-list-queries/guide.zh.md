---
kind: upgrade-guide
description: "ForgeViewerQuery 新增必填的 state、order 和 author，ChangeRequestSummary 新增必填的 state 和 createdAt，Forge 提供方的登录用户列表以及 listForViewer 的每个调用方都要修改。"
---

# Forge 的登录用户列表按一种状态、一种排序和一位作者读取

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-experimental-forge` 的 `ForgeViewerQuery` 新增三个必填字段：`state`（`'open'`、`'merged'` 或 `'closed'`，其中 `closed` 不含已合并的变更请求）、`order`（新类型 `ForgeViewerOrder`：`'updated'`、`'newest'` 或 `'oldest'`）和 `author`（一个登录名，`null` 表示全部作者）。此前列表固定是全部作者的打开的变更请求，最近更新的在前。`ChangeRequestSummary` 新增必填的 `state`（读取该列表时指定的状态）和 `createdAt`（ISO 8601 创建时间）。`ForgeProvider.listForViewer` 和注册表的 `listForViewer` 接收扩充后的查询；`countForViewer` 仍然只统计打开的变更请求。

[forge-github](../../../../packages/experimental/forge-github/README.zh.md#use-this-package) 和 [forge-gitlab](../../../../packages/experimental/forge-gitlab/README.zh.md#use-this-package) 会读取这三个字段。`@deepseek-ai/dsh-experimental-client-ui-forge` 的 Remote 流 `forgePanel.reviewLists` 的参数由单个仓库改为 `ForgeReviewQuery`（`{ repository, states, order, author }`）。

受影响的是提供 `ForgeProvider.viewer`、调用 `listForViewer`、构造 `ChangeRequestSummary`，或调用 `forgePanel.reviewLists` 的第三方插件。

## 迁移

1. 在提供方的 `listForViewer` 中读取 `query.state`、`query.order` 和 `query.author`：只列出该状态的变更请求，按该顺序截取到 `query.limit`，`author` 不是 `null` 时只保留该登录名的作者。
2. 给提供方返回的每个 `ChangeRequestSummary` 设置 `state` 和 `createdAt`。
3. 在每个调用方传入这三个字段。此前的列表对应：

   ```ts
   import type { ForgeViewerQuery } from '@deepseek-ai/dsh-experimental-forge'

   const query: ForgeViewerQuery = {
     host: 'github.com', filter: 'review-requested', repository: null, limit: 50,
     state: 'open', order: 'updated', author: null,
   }
   ```

4. 把 `forgePanel.reviewLists(repository, signal)` 改成 `forgePanel.reviewLists({ repository, states: ['open'], order: 'updated', author: null }, signal)`。
5. 运行类型检查，然后打开代码评审页，确认视图菜单里的“已合并”和“已关闭”列出了提供方为这两种状态返回的变更请求。
