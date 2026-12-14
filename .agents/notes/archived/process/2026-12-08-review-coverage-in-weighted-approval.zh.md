# Agent Note: 在加权审批评论中展示评审领域覆盖

Status: implemented
Archived: 2026-12-13

[English](2026-12-08-review-coverage-in-weighted-approval.md) | 中文

## Problem

评审领域覆盖原本位于 `Policy / Approve Check` job，由 action 发布 `Policy / Reviewer Check`。还有文件待评审时，这个 check run 会是 `action_required`，GitHub 把它渲染成失败检查；这项仅作参考的结果还在加权审批 machine 之外重复了一套事件接线。该 job 把 review check 合并进来时替换掉了原本应由 `MERGE_POLICY_HEAD_DIFF` 控制的 head-diff approval check，因此批准后又有文件变更时的 approval-allow 约束不再运行。即使 check 仓库已经算出了评审人，machine 的状态评论也不写出他们，因此等待评审的拉取请求同时有一行失败的 CI 和一条不说明该找谁的评论。

## Decision

加权审批 machine 在独立的只读 `review_coverage` job 中运行 check 仓库的 `review` action。该 job 用 `contents: read` 和 `pull-requests: read` 签发审批 App 读 token，先为 resolver 检出可信默认分支，再从触发事件解析目标 PR，只把 head 作为 git 数据检出，并以 `publish-check-run: false` 调用 action。它没有 PAT、environment secret 或写 token；该 job 失败不会跳过 `evaluate`，后者会把评审覆盖报告为不可用。

规则、计算和 Markdown 渲染都由 action 负责。它暴露单行 `review_result` output，包含 `schemaVersion` 1、`complete` 和 `markdown`；Markdown 已按输出语言本地化，不含 `@` mention。coverage job 按 PR 串行执行，并把 resolver 得到的 head 随结果传递。publisher 只在该 head 仍等于被评估 PR 当前 head 时接受这一版本和这些字段，head 不一致或其它异常内容按不可用处理，并额外去掉 `@`；它只把 Markdown 插入评论，不解释领域、文件或评审人。输出约定属于 check 仓库的 action 文档。

每次非 Draft 评估都会运行 coverage 步骤；Draft 事件跳过它的 head checkout、Node setup 和 action，但仍会删除状态评论。状态评论始终包含加权分数和当前评审段落；评审未完成时，原生 approval 发布后评论仍保留，结果缺失或 head 不一致时显示不可用。评审覆盖只是建议：它不会改变分数、阻塞评审或 approval 判定。evaluate job 使用 `!cancelled()`，因此 coverage job 失败或被跳过时仍会运行，但运行被取消后不会继续发布。旧 Policy job 恢复为 action 的 `head-diff` 模式，继续由 `MERGE_POLICY_HEAD_DIFF` 控制：`report` 让 CI job 保持成功、只对失败的 approval check 输出 annotation，`block` 让 job 失败，`off` 跳过。它不再发布评审 check run，也没有新的开关控制评审显示或 approval check。

## Alternatives considered

**保留独立 check run 并把图标变成中性。** 否决：中性行仍然重复一套 workflow，而且状态评论依然缺少 machine 应提供的评审指引。

**让评审覆盖阻塞原生 approval。** 否决：approval 只由加权分数规则决定；评审覆盖用于提醒评审人，不通过这个 workflow 改变合并规则。

**在 evaluate job 里运行 action。** 否决：evaluate job 持有机器账号 PAT 和 App 私钥；在发布前运行另一个仓库的 action，会让那段代码改写 publisher 或读取 PAT。

**把评审规则和计算移植到 harness 仓库。** 否决：这会复制规则和本地规则工具；check 仓库继续作为计算和渲染的唯一所有者，harness 只消费带版本的 envelope。

## Consequences

评审覆盖会让每次评估多一个 job，包含 checkout、历史 fetch 和 action 的运行时间；这个 job 失败不会让加权判定失败。结果缺失或格式错误而评论存在时显示不可用；approval 成功且评审覆盖完成或不可用时，状态评论被删除。没有任何 workflow 路径再为评审覆盖调用 check-run API，因此新评估不会创建 `Policy / Reviewer Check` 行；旧 check run 仍留在旧提交上。恢复后的 head-diff job 是普通的 Actions `Approve Check` check：失败会显示在 Checks 中，而合并保护仍取决于仓库是否要求该 check。harness 使用最小化的固定契约；修改 `markdown` 展示或评审内部逻辑不需要改 harness，除非 envelope 升级版本。

## Verification

`pnpm run test:approval-policy` 覆盖结果解析、不可用与 head 不一致处理、不含 mention 的评论渲染、approval 后保留评论，以及各触发入口的 resolver 输出。`scripts/ci-workflow.spec.ts` 固定了只读 job 的 token、无 PAT、action 输入、输出接线、按 PR 的 concurrency、Draft 跳过的步骤、条件、`!cancelled()` 评估、`REVIEW_RESULT_JSON` 与 head 输入，并固定 `head-diff` Approve Check 不签发 token、也没有 check-run 权限。check 仓库测试覆盖 action output 与 `publish-check-run: false`。
