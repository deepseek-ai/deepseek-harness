# Agent Note: Weighted approval 增加机器账号 review 试点

Status: implemented
Archived: 2026-12-13

[English](2026-11-18-weighted-approval-as-review.md) | 中文

## Problem

本文记录提交状态仍用于强制执行计分策略时的试点。下文的规则集设置、凭据授权和观测结果描述的是试点阶段，而非当前配置。[退役决策](2026-12-03-retire-weighted-approval-checks.zh.md)取代了发布提交状态和检查运行的安排；机器账号身份和凭据分工仍然沿用。

必填的 `weighted approval` commit status 把审批决定留在 CI 检查组里。它在策略满足前一直是 `pending`，所以等待审批看起来像 CI 正在运行，并且用自定义 status 重复了仓库原生的 review 要求。Issue #6719 记录了后续 `pull_request_target` 运行可能让 merge box 停在 `Expected`，而 API 报告 `success`。

此前的 [关于 commit status 的决定](../../archived/process/2026-10-20-weighted-approval-status-gate-with-check-run-label.md)保留了该 status，因为必填 check run 无法稳定关联到拉取请求 head。直接替换 status 会在基于 review 的要求得到验证之前移除对两点策略的唯一强制执行。GitHub App 身份无法满足基于团队的 required reviewer，因为 App 安装不是团队成员，所以 review 必须由用户账号提交。

## Decision

分阶段上线期间保留 commit status 要求。旧版 `weighted-approval` workflow 继续在既有路径发布 `weighted approval` commit status 和 `weighted approval decision` check run，处于启用状态的 ruleset 20925054 继续要求该 status 和一个 approving review。机器账号的 review 可以满足这一 review 数量要求，但无法满足该 status；低于加权阈值的拉取请求仍被该 status 阻塞。旧版 workflow 声明 `permissions: {}`，没有任何步骤用 job token 读取或写入。它在 checkout 之前签发一个只读 App token（`contents: read`、`pull-requests: read`），该 token 为空时在 checkout 前停止。一个单独的 App token 拥有 `statuses: write` 和 `pull-requests: write`，用于写入 commit status、委托的人类 review dismissal 和 review request；一个仅含 `checks: write` 的 App token 写决定 check run。决定凭据是可选的：它缺失或 check 写入失败都不会改变必填 status。任何路径都不回退到 job token。试点开始时，必填 status 绑定到 GitHub Actions（集成 ID 15368）；App 是 5409087，因此在 ruleset 的预期来源改变之前，App 发布的 status 不满足该要求。旧版 publisher 仍是委托的人类 review dismissal 和 review request 的唯一写入者。

第二个 workflow `weighted-approval-machine` 以带标记的 status 评论和原生 approving review 发布同一决定；评论由 `dsh-weighted-approval[bot]`（App ID 5409087，用户 ID 345756341）署名，review 由机器账号 `deepseek-ai-harness`（用户 ID 359032549）署名。它复用评分策略，以及无权限的 `weighted-approval-review-event` workflow 转交路径。它声明 `permissions: {}`，从不读取 job token。一个只读 App token（`contents: read`、`pull-requests: read`）为 checkout、setup 和所有仓库读取提供认证：拉取请求、review、评论、权限、合并历史、production ownership 和当前 review 状态。一个单独的、只含 `pull-requests: write` 的 App token 创建、更新和删除 status 评论。job token 的评论写入在拉取请求 #9313 上返回 403 `Resource not accessible by integration`；该单独 token 取代该写入，拉取请求评论属于 `pull-requests: write` 的权限范围，因此 App 不需要 `issues` 权限。它的 PAT 只写 approving review 和对该 approval 的 dismissal。它从不 dismiss 人类 review，也不发起 review request。由审批 App 机器人账号（用户 ID 345756341）署名的 `issue_comment` 事件不会启动评估，因此试点自己的评论更新不会触发运行。其它作者的事件仍按当前和先前正文中的 `/delegate` 规则处理，包括人类把命令编辑成或编辑掉标记的情况；标记只决定 status 评论归属，不决定事件过滤。

只读 App token 读取试点所需的全部仓库输入（拉取请求、review、评论、权限、合并历史、production ownership 和当前 review 状态）。评论 token 写入带标记的 status 评论，GitHub 把该评论归属于 `dsh-weighted-approval[bot]`；publisher 按该数字用户 ID 和首行标记识别自己的评论，并在创建评论后校验返回的评论署名该账号。PAT 只用于 `/user` 身份校验，以及提交或 dismiss 试点的带标记 review；所有仓库读取都使用读 token，git 子进程只通过 per-server HTTP header 接收读 token，分类器子进程不接收任何凭据变量。`evaluate` job 以字面量声明 `environment: weighted-approval`；该固定环境提供 PAT 取值。App 私钥是仓库 secret；其消费者是旧版的读、旧版写和决定签发、机器 workflow 的读和评论签发，以及机器 workflow 的只读评审覆盖 job（`.github/workflows/weighted-approval-machine.yml`）；可复用 workflow 的 `workflow_call` 以 `required: true` 声明 `DSH_APPROVAL_APP_PRIVATE_KEY` 和 `DSH_APPROVAL_BOT_TOKEN`，调用它的旧版 publisher 只转发名称（`DSH_APPROVAL_APP_PRIVATE_KEY: ${{ secrets.DSH_APPROVAL_APP_PRIVATE_KEY }}`、`DSH_APPROVAL_BOT_TOKEN: ${{ secrets.DSH_APPROVAL_BOT_TOKEN }}`），不使用 `inherit`。即使被调用 job 的环境提供 PAT 取值，调用方仍必须传入每个名称；同名时环境 secret 优先于仓库或组织 secret。独立触发路径不变：它们的 `evaluate` job 声明同一环境并直接读取 PAT，也直接读取仓库作用域的 App 私钥。该环境的部署分支策略只允许 `master`，没有 tag 规则，并禁用管理员绕过；不满足该策略的部署会在 job 的步骤开始前被拒绝。`required: true` 会让省略某个 secret 的调用方失败，但不证明该 secret 有值。[GitHub 文档：在可复用 workflow 中传递 inputs 和 secrets](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows)记录了按名称传入与环境优先级。这些签发合计需要 App 及其 `deepseek-harness/deepseek-harness` 安装拥有 `contents: read`、`pull-requests: write`、`checks: write` 和 `statuses: write`；没有任何 secret 取值或 workflow 配置提供这些权限。对 App 和组织 installations 的回读报告 `checks: write`、`metadata: read` 和 `pull_requests: write`，安装处于启用状态并已选择该仓库，但没有列出 `contents: read` 或 `statuses: write`；还没有任何运行使用过 App 读 token、用 App 写过 commit status，或用 App token 写过评论。读或旧版写签发失败会阻塞 run；决定 token 缺失或失败时跳过决定 check，必填 status 不变；评论阶段在必须修改评论时失败。任何阶段都不回退到 job token。在提交或 dismiss review 之前，它通过 `/user` 按数字用户 ID 和 login 校验该 PAT 属于机器账号；缺失或错误的值会让 run 在该写入前失败。它按机器账号用户 ID 识别自己的 review，因此其它账号复制的 marker 会被忽略；status 评论还要求首行标记，因此该 App 账号写入的其它评论不会被当作 status 评论。

试点发布：

- 策略未满足时，用 App token 创建或更新一条带 `<!-- weighted-approval -->` 标记的评论。评论列出分数、计入的 approval、剩余点数、阻塞的 change request、仍在等待的委托 review，以及没有写权限的 review。
- 策略满足时，用 PAT 针对被评估的提交发布带同一标记的 `APPROVE` review，等 review 记录后才删除该评论。提交失败时评论保留。如果最近一条 review 已经是该提交的 `APPROVED`，不再提交第二条。
- Draft 会撤回每一条带标记的机器账号 `APPROVED` review，并删除评论；Draft 永远不会被 approve。阻塞的 change request 或低于阈值的分数也会撤回这些 review，然后发布或保留评论。
- 提交 approval 之前，它用只读 App token 重新读取拉取请求，并在其关闭、变为 draft 或 head 变化时让 run 失败。review 携带被评估的 commit ID，试点会校验返回的 review 指向该提交。

试点不在评估前 dismiss 自己的 approval，因为 dismiss 本身会是一次 review 事件，并触发另一轮评估。评论令牌和 App slug 来自同一次签发；slug 缺失或不符时不写评论。两个发布账号都不能参与计分或委托。需要写 review 时，试点先校验 PAT 的身份：提交 approval 之前，以及撤回期间 dismiss 带标记的 approval 之前。PAT 缺失或错误会让 run 在该写入前失败。需要 dismiss 先前的带标记 approval 时，该失败发生在 publisher 更新或删除 status 评论之前，所以旧 approval 和评论都保持原样。身份校验之后，评分失败会尝试 dismiss 每一条带标记的机器账号 approval，然后让 run 失败。setup、凭据或 API 失败以及未送达的事件仍可能留下较早的 approval，因此这些路径上不能保证失败时没有 approval。ruleset 20925054 和 27532727 的 stale-review dismissal 都保持关闭，所以发布后的 push 不会自动撤回 approval；下一次评估会重新给新 head 计分。策略仍满足时，显式 dismiss 该 approval 会触发一次评估，并为当前 head 提交新的 approval。workflow run 是异步的，因此拉取请求可能短暂显示针对较早提交的 approval。这些是试点的限制；在错误行为、延迟和 stale approval 行为得到处理并验证之前，不启用 required review team。

发布由 `DSH_APPROVAL_REVIEW_SCOPE` 控制：未设置时禁用试点；一个精确的十进制拉取请求编号只发布该拉取请求；`all` 广泛发布打开的拉取请求事件。`workflow_dispatch` 输入 `pull_number` 在 scope 选中该拉取请求时，从默认分支重新评估一个打开的拉取请求。试点期间 ruleset 27532727 保持禁用，不增加单独的要求。处于启用状态的 ruleset 20925054 要求一个 approving review 和 `weighted approval` status；机器账号的 review 满足该 review 数量要求，但低于加权阈值的拉取请求仍被该 status 阻塞。

在试点验证评论更新、approval 提交、dismissal、head 绑定、错误行为、延迟和 stale approval 行为之后，重新评估该要求将覆盖的每个打开的拉取请求，并检查其已发布的评论或 approval。在一个临时分支上配置隔离的 ruleset，其 include 条件只写该分支的精确名称，把一个只有机器账号一名成员的团队设为所有文件的 required reviewer，`minimum_approvals: 1`，并用拉取请求验证根目录文件、dotfile 和嵌套文件；不要在测试中把该团队加入 ruleset 20925054 或 27532727，不要把测试 ruleset 应用于生产分支，并在测试后删除它。验证之后，把同一团队和覆盖要求涉及路径的文件模式加入 ruleset 27532727，并启用该 ruleset。该要求使机器账号的 approval 成为强制要求。只有该团队要求得到验证后，发布流程才退役旧版 status 要求和 publisher。在此之前不移除两者。

## Verification

试点以如下测试、观测和条件判断是否扩大覆盖范围；它们不是已退役发布程序的部署说明。

审批策略套件用 `pnpm run test:approval-policy` 运行 keyless 测试，覆盖两个 publisher：旧版 status 发布；按 `dsh-weighted-approval[bot]` 账号和首行标记识别 workflow 评论；用机器 PAT 发布和 dismiss approving review；读/写 token 分工，要求 App 读 token 且没有 job token 回退；App 评论 token 只含 `pull-requests: write`；旧版 status 和 dismissal 写入只含 `statuses: write` 和 `pull-requests: write`；仅含 `checks: write`、缺失或写入失败都不会改变必填 status 的 advisory 决定 token；PAT 的惰性身份校验；凭据失败；撤回；scope 选择；机器身份；head 绑定；委托；计分；以及 API 失败。`scripts/ci-workflow.spec.ts` 中的 workflow 测试钉住可信 checkout、无权限的 review 事件转交、两个 workflow 的空 `permissions`、不存在 `github.token` 和 `GITHUB_TOKEN` 引用、读 token 签发及其在 checkout 前的预检、checkout 和 `setup-python` 显式传入读 token、旧版写和决定签发、`evaluate` job 上的字面量 `weighted-approval` 环境、两个 `required: true` 的 `workflow_call` secret 声明与所有调用方只转发名称、App 评论 token、没有 `issues: write`、按 App 机器人用户 ID 的评论事件过滤、scope 变量、workflow-dispatch 输入、事件和命令。

已合并的 #9005 探针只在一个专用探针环境上测量了手动 `workflow_dispatch` 运行的环境隔离：其受保护的 job 在 `master` 读到 marker secret，同一个 job 在 topic 分支上的任何步骤执行前被拒绝，而没有环境的独立 control job 在 topic 分支上运行，并断言 marker 不存在。它没有测量 `pull_request_target`、`workflow_run`，也没有测量旧版 publisher 发起的委托 `workflow_call`。在试点覆盖第二个拉取请求之前，先在一个隔离的拉取请求上验证 `evaluate` job 能到达 `weighted-approval` 环境，并在这三条路径上读取两个凭据：环境提供的 PAT，以及按名称转发的 App 私钥。确认每次运行都为该环境记录一次部署，并完成其评估状态所需的写入：App token 的 status 评论，或 PAT 的身份校验与 approving review。测试期间把 scope 设为该拉取请求的编号，在三条路径全部通过前不要设为 `all`。

线上发布分阶段进行，且不在本次改动中执行：本次改动不设置该变量、不启用 ruleset 27532727、不移除旧版 status 要求、不授予安装权限，也不改变必填 status 的来源。当时试点的唯一线上目标拉取请求 #9313 没有 status 评论：2026-11-30 的一次运行完成了评分，`POST /repos/deepseek-harness/deepseek-harness/issues/9313/comments` 用 job token 返回 403 `Resource not accessible by integration`，因此该次运行没有发布评论。更早的运行确实以 `deepseek-ai-harness` 发布了原生 approval，包括拉取请求 #9313 上 2/2 分的 review 6073275398，撤回把这些 review dismiss 了。计划中的运行不能作为 App 评论写入成功的证据；上面的回读报告了该权限，但 App token 的评论写入、App 读取和 App status 写入仍未观察到。scope 只选择拉取请求 #9313，没有设为 `all`。在启用覆盖前，先在一个隔离目标上验证 App 读 token 能通过 checkout 和历史 fetch、App 能发布必填 status、App 评论以 `dsh-weighted-approval[bot]` 出现并被删除。然后确认机器账号提交一条 `APPROVE` review，其 `commit_id` 是当前 head、`user.id` 是 359032549；仅凭 `reviewDecision` 为 `APPROVED` 无法看出是谁批准、批准的是哪个提交。低于两点的拉取请求保留评论，且没有机器账号的 approval。验证 App token 的委托 dismissal 不会留下重复或过期的评估：该 dismissal 会启动 review-event workflow（它会重新运行两个 publisher）和显式 `evaluate-machine` 调用；每个 publisher 都必须串行化自己的运行并重新读取当前状态。然后把变量设为 `all`，在打开的拉取请求事件上验证相同行为。在启用团队要求前，重新评估每个匹配的打开的拉取请求。Ruleset 20925054 把必填 status 绑定到 GitHub Actions（集成 15368）；不要移除该要求，也不要把它配置为接受任意来源。隔离验证之后，为每个现有 head 的当前提交发布一个 App status，并在一次协调变更中把必填 status 的预期来源切换到 App（5409087）。在 App status 覆盖某个 head 的当前提交之前，不要依据切换前的 GitHub Actions `success` 合并该 head。切换后，切换前的 GitHub Actions status 仍留在对应 head 上，但不再满足要求，每个受覆盖的 head 都需要该 App status。只有在 required review team 配置完成，且其错误行为、延迟和 stale approval 行为得到验证之后，才退役旧版 status。

## Alternatives considered

**直接替换 commit status。** 否决，因为它在基于 review 的要求得到验证之前就移除强制执行；ruleset 27532727 处于禁用状态，required review team 也未经验证。

**用 GitHub App 发布 review。** 否决，因为 App 安装不能加入团队，无法满足未来只有一名成员的团队 required reviewer。

**把试点 PAT 保留为仓库或组织 secret。** 否决，因为任何有写权限的用户都可以推送一个修改过的 workflow 分支，在没有环境的情况下读取该 secret；环境作用域的副本对不声明 `weighted-approval` 的 job 不可用，而该环境只允许 `master` 部署。

**保留 job token 用于仓库读取和 status 写入。** 否决，因为 workflow 的 `permissions` 作用于每个步骤，checkout、setup 和评估会共用这个可写 token。独立的 App 签发把每种读写限制在需要它的阶段，`permissions: {}` 则移除了回退。

**永久保留 commit status。** 否决，因为该 status 仍是阻塞合并的 CI 条目，并可能显示 `Expected`（issue #6719）；试点的目的就是在验证后替换它。

**试点不设 scope 限制。** 否决，因为意外的评论或 review 状态会波及每个拉取请求；scope 变量先把影响限制在一个试点拉取请求，再扩展到 `all`。

**让试点同时协调委托 dismissal 和 review request。** 否决，因为两个 publisher 会写同一批人类 review；并存期间旧版 publisher 保持唯一写入者。

**第一轮就要求该单成员团队。** 否决，因为试点失败会阻塞每个拉取请求；团队要求等待验证。

## Consequences

并存期间，处于启用状态的单个 approving review 要求可以由机器账号的 review 满足，而低于加权阈值的拉取请求仍被必填 status 阻塞。在 ruleset 27532727 和团队要求启用之前，它们不增加强制执行。评分失败会尝试 dismiss 试点的 approval，但 setup、凭据或 API 失败以及未送达的事件可能留下较早的 approval；发布后的 push 也可能让较早提交的 approval 保留到下一次评估。reviewer 必须检查被评审的提交。

评论由 App token 以 `dsh-weighted-approval[bot]` 身份写入，所有仓库读取使用只读 App token，PAT 只保留给 review 写入。旧版 status、dismissal 和 review request 写入使用单独的 App token，决定 check run 使用仅含 checks 的 App token；两个 workflow 都不使用 job token。试点的首个线上目标拉取请求 #9313 没有机器账号的 status 评论，因此评论归属的变更不需要迁移；`github-actions[bot]` 或机器账号 PAT 早先创建的评论不再被识别、更新或删除。调用方 job 不新增权限并声明 `permissions: {}`；它按名称转发 App 私钥和 PAT。试点回读时，App 安装授予 `checks: write`、`metadata: read` 和 `pull-requests: write`，缺少 `contents: read` 和 `statuses: write`，需要所有者授予或接受。没有这些权限时，读预检或 status 写入会失败关闭，而 pending 写入之前的失败可能留下较早的 `success`。在 ruleset 20925054 要求 GitHub Actions（集成 15368）期间，App 发布的 status 不满足必填 status；把期望来源切换到 App（5409087）是独立的协调变更，必须在隔离验证之后进行。此后每个现有 head 都需要一个覆盖当前提交的 App status：切换前的 GitHub Actions `success` 仍留在该 head 上，但在期望来源变更后不再满足要求。新增授权也会扩大共享私钥可签发的 token 权限：持有者现在已能签发 `pull-requests: write` 和 `checks: write`；App 及其安装授予 `contents: read` 和 `statuses: write` 后，还能签发这两项。切换之后，`statuses: write` 使私钥持有者能够发布满足要求的 status；切换之前，要求只接受 GitHub Actions 的 status，同一 token 无法满足要求。没有任何缓解措施得到验证：消费者仍共用一个仓库 secret，本仓库也没有记录它们之外是否还有副本。在每个消费者都被清点并分别受到保护、迁到单独作用域的凭据或被吊销，且这些 workflow 之外的副本被吊销之前，私钥可签发的权限范围是未决的运维风险；按 token 限制不能隔离私钥。

机器账号需要对仓库的写权限。其 PAT 必须轮换，并且只保存为 `weighted-approval` 环境 secret `DSH_APPROVAL_BOT_TOKEN`；仓库作用域不得保留副本，并且必须移除本仓库对同名组织 secret 的访问权限，因为不声明该环境的 job 可以读取任一副本。PAT 的 review 写入仍受机器账号的仓库授权限制，试点不承诺 GitHub 允许该写入。App 安装的 `pull-requests: write` 比 PAT 的仓库写权限窄。GitHub 会拒绝机器账号对自己创建的拉取请求提交 approval。启用单成员团队要求后，人类 approval 无法满足该团队要求，因此机器账号创建的拉取请求不得以受覆盖的 ref 为目标。

团队要求生效后，机器账号的 approval 成为强制要求，加权分数决定每个拉取请求能否合并；任何有写权限的人类 approval 都不再单独满足要求。退役 status 后，后续 `pull_request_target` 运行不再出现 `Expected` 故障。旧版 publisher 的 job 不再是必填检查；试点评估失败会作为失败的 run 出现，但不会阻塞已有 required team approval 的合并。
