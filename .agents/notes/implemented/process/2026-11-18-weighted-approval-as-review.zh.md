# Agent Note: 通过必需的团队评审执行加权审批策略

Status: implemented

[English](2026-11-18-weighted-approval-as-review.md) | 中文

## Problem

提交状态一直显示为等待时，等待评审容易被误认为 CI 尚未完成。普通的单人批准要求无法执行加权计分规则：即使策略要求两分，它也接受仅值一分的评审。

## Decision

GitHub 规则集 `27532727` 对受保护分支上的所有文件都要求团队 `20755048` 的一次批准。该团队唯一的成员是 `deepseek-ai-harness`。[审批发布工作流](../../../../.github/workflows/weighted-approval-machine.yml) 计算分数，并以该账号对本次评估的提交给出原生评审。当非草稿 PR（Pull Request）不满足策略时，审批 App 在会话评论中说明还缺哪些条件。两个发布账号都不能贡献或委托分数。

规则集 `20925054` 不要求 `weighted approval` 提交状态。工作流既不发布该状态，也不发布 `weighted approval decision` 检查。委托仍需要独立的写入方：[委托工作流](../../../../.github/workflows/weighted-approval.yml) 撤销被委托命令取代的人工评审、请求评审，并在确认撤销后调用原生审批发布工作流。计分、凭据和恢复方法见[审批策略](../../../../.github/review-ownership/README.md)。

## Verification

在 GitHub 上核对必需的团队及其成员，而不仅看批准数量。针对当前提交的机器审批状态为 `APPROVED`，用户 ID 为 `359032549`，且 `commit_id` 等于 PR 当前的提交 ID。Actions 作业成功不能证明存在这样的评审。

## Alternatives considered

**保留必需的提交状态或自定义检查。** 这会重复报告同一项审批结果。[早期的提交状态决策](../../archived/process/2026-10-20-weighted-approval-status-gate-with-check-run-label.md) 还记录了为何不能依赖检查与 PR 的关联来执行此要求。

**让 GitHub App 提交必需的评审。** App 安装实例无法加入指定团队。它的安装令牌能写说明评论，但只有机器账号能提交所需的批准评审。评审凭据只能保存在受保护的环境中，而不能保存在分支工作流可以读取的仓库密钥中。

## Consequences

评审者可以区分等待批准与等待 CI。历史提交状态和检查记录可能仍然可见，GitHub Actions 也仍然列出工作流作业。机器账号不能批准自己的 PR，因此不得向团队规则覆盖的分支发起 PR。

发布工作流在提交评审前重新核对 PR 的当前提交，并在计分失败后尝试撤销带标记的机器审批。事件未送达、环境准备或凭据出错、撤销失败，都可能使先前的批准继续生效。应检查评审对应的提交，并重新评估当前提交，而不能只依赖汇总的评审结果。
