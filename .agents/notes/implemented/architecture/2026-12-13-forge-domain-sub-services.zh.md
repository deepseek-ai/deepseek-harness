# Agent Note: Forge domain sub-services

Status: implemented

[English](2026-12-13-forge-domain-sub-services.md) | 中文

## Problem

`ctx.forge` 原来是一个 1180 行的类，38 个公开方法平铺在一层：提供方注册、状态轮询、对变更请求的修改、代码读取、评审、讨论，以及当前登录用户的列表。`ForgeProvider` 的 39 个成员同样平铺，其中 24 个可选。有五组成员属于一起，例如 `commits` 与 `compare`、`viewedFiles` 与 `setViewed`；接口把每个成员单独声明为可选，注册表因此要在运行时为其中四组检查只实现了一半的提供方，并在没有 `fetchBriefs` 时忽略 `briefBatchSize`。GitHub 与 GitLab 提供方各是一个类，分别 775 行和 632 行。使用方无法声明自己用到服务的哪一部分，提供方的作者也看不出哪些成员属于同一组。

## Decision

**`ctx.forge` 下的六个子服务。**`ctx.forge` 保留注册、家族描述、URL 映射、按 head 分支查找和就绪探测。针对单个变更请求的调用分在 `ctx.forge.status`、`actions`、`code`、`review`、`discussion` 与 `viewer` 上。每个子服务都是名为 `forge:status` 这样的 Cordis 服务，由 forge 插件在自己的 fiber 上创建，所以使用方在 `inject` 里列出 `forge` 和它调用的每个子服务。子服务不保存状态：六个子服务都调用同一个 `ForgeCore`，这是一个普通的类，保存已注册的提供方、监听和轮询循环。子服务把调用方的上下文传给 core，用于 effect、日志和事件，所以一个监听仍然随发起它的插件结束。

**每个域有一条依据。**`ctx.forge` 放不针对单个变更请求的调用。`status` 放轮询及其结果。`actions` 放对变更请求本身的修改，快照用一个能力字段声明其中每一项，例如 `canRerunChecks`、`canRequestReviews`、`branchUpdates` 或 `autoMerge`；`rerunChecks`、`requestReviews` 与 `reviewerCandidates` 因此属于 actions。`code` 读取仓库内容。`review` 放评审讨论、已提交的评审和已审阅标记，它们都在某个 head 提交上读写。`discussion` 放描述、动态和会话评论，它们不指向某个提交。`viewer` 放当前登录用户跨仓库的列表。`gh` 与 `glab` 的命令分组、GitHub 与 GitLab 的 REST 分类划的是同样的界线，只有一处不同：两家平台都把重跑放在 CI 读取旁边，所以这里 `fetchChecks` 与 `rerunChecks` 分在两个子服务里。

**`ForgeProvider` 使用同样的六个分组。**`status`、`actions` 与 `code` 必须提供；`review`、`discussion` 与 `viewer` 可选。属于一起的成员组成一个可选分组：`actions.reviewers`、`code.history`、`review.viewed` 以及 `viewer` 本身的成员全部必填，`status.briefs` 必须提供 `fetchBriefs`，`briefBatchSize` 可选。只实现一半的写法无法通过编译，注册表没有为此设运行时检查。

**每个提供方里每个分组一个类。**`GitHubProvider` 与 `GitLabProvider` 保留 URL 映射、按 head 分支查找和就绪探测，并在一个共享的 client 之上为每个分组创建一个类；client 保存主机检查、命令行访问和失败映射。注册表在分组对象上调用每个方法，所以方法里的 `this` 是所在分组。

**六个名字去掉重复的域名词。**`review.read`、`review.write`、`review.submit`、`viewer.sources`、`viewer.list` 与 `viewer.count` 取代 `readReview`、`writeReview`、`submitReview`、`viewerSources`、`listForViewer` 与 `countForViewer`。

**带类型的失败。**`findByHead` 在提供方不服务该主机、请求被拒绝、主机没有应答、回答无法读取时返回 `ForgeFailure`。提供方对调用方参数的检查，以及对没有提供方的 forge 的调用，抛出带代码的 `ForgeError`，这是仓库的错误类型化规则对调用方需要分辨的失败的要求。Config 校验、注册表拒绝的注册，以及提供方无法使用的主机回答，抛出普通 `Error`。

## Alternatives considered

**三个较粗的部分，而不是六个。**六个部分各有上面的一条依据；更粗的部分会把依据不同的成员放在一起。

**根服务上的普通对象，而不是 Cordis 服务。**调用处的写法相同，但使用方无法在 `inject` 里写出自己用到的部分，而且 `watch`、`watchBrief` 与 `register` 把 effect 记在调用方的上下文上，每个对象都需要自己的办法得到这个上下文。

**用一个函数从平铺的提供方类构造分组。**提供方的类保持原来的大小，每个成员有两个名字：平铺的方法和分组后的方法。

**把成对的成员保留为各自可选，并保留运行时检查。**分组用类型约束了成对关系，任何能通过编译的提供方都走不到这类检查，所以注册表不设这类检查。

**把 `rerunChecks` 放在 `status`。**这符合平台的分组，但 `rerunChecks` 会写入平台，并和其他 action 一样返回 `ForgeActionFailure`。

## Consequences

- 插件读取未在 `inject` 中列出的子服务时，在读取处抛错；[升级指南](../../../../docs/upgrade-guide/v0.4.0-alpha.2/forge-service-domains/guide.zh.md)列出了第三方使用方和提供方要做的迁移。
- 轮询、分批、失败分类、事件、Config 键、错误消息和 Session 数据都不变。`forgePanel` Remote 的方法名不变。
- 只实现一组中一半成员的提供方无法通过编译；没有经过类型检查的这类提供方，会在注册表读取缺失成员的地方以 `TypeError` 失败。
- [Forge 子系统](../../../../docs/subsystems/forge.zh.md)说明每个子服务和提供方分组。
