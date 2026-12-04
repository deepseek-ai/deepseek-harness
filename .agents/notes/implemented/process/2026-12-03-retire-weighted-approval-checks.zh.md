# Agent Note: 停止发布加权审批的提交状态与检查运行

Status: implemented

[English](2026-12-03-retire-weighted-approval-checks.md) | 中文

## Problem

[机器账号评审试点](2026-11-18-weighted-approval-as-review.zh.md)保留了提交状态，直到必需的团队评审能够执行两分策略。团队要求生效后，再用提交状态和检查运行发布分数，就会在 Checks 中重复报告同一审批结果，并让等待评审看起来像 CI 尚未结束。

## Decision

规则集 `27532727` 要求团队 `20755048` 的一次批准，该团队的唯一成员是 `deepseek-ai-harness`。规则集 `20925054` 不要求 `weighted approval` 提交状态。工作流既不发布该状态，也不发布 `weighted approval decision` 检查运行。原生审批发布工作流仍提交或撤销自身带标记的评审，并在 PR 评论中说明未满足的策略要求。[委托工作流](../../../../.github/workflows/weighted-approval.yml)仍撤销被委托命令取代的人工评审、请求评审，并在确认撤销后调用原生审批发布工作流；这些操作不需要 `statuses: write` 或 `checks: write`。

## Alternatives considered

**保留提交状态和检查运行，仅供参考。** 团队评审成为必需项后，这两者都不再执行计分要求，只会重复报告原生评审结果，还需要额外的写权限。

**删除委托工作流。** 这样也会删除负责撤销被委托命令取代的评审、发起评审请求的写入方。原生审批发布工作流仅管理自己的评审，不管理人工评审。

## Consequences

既有提交状态和检查运行不会被删除，Actions 作业仍出现在 Checks 中。此改动不会修改规则集、团队成员或 App 安装权限。仍要求上述任一项的仓库必须先建立等效的强制审批机制并移除过时要求，再部署此改动。工作流作业成功不等于已经批准：应按[审批策略](../../../../.github/review-ownership/README.md#verification-and-recovery)核对机器评审是否针对 PR 当前提交。

## Rollback

要恢复发布，在可信的默认分支上恢复旧发布程序及其按权限分别申请 App 令牌的配置，同时保留必需的团队评审。在重新要求提交状态之前，确认指定 App 能发布等待中和最终状态，且每个受规则覆盖的未关闭 PR 的当前提交都有重新评估后的状态。将必需状态绑定到该 App，而不是允许任意来源；在移除团队要求前，确认分数不足的 PR 仍无法合并。仅恢复工作流代码不会更改分支保护设置。
