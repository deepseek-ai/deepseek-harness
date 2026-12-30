# Agent Note: dsh 与 vendor 通过 npm OIDC 发布，初始化与发版分开

Status: implemented

[English](2026-12-27-npm-oidc-publication.md) | 中文

## 问题

npm 将停止用绕过 2FA 的 token 直接发布，而[发布序列](2026-08-10-npm-release-sequences.zh.md)正是这样发布的。替代方式是通过 GitHub OIDC 的 trusted publishing，它按包授权：包名必须已经存在，授权须由人工完成 2FA 后添加，并且 48 小时内没有通过它成功发布过一次就会过期。dsh 每次发版有 449 个包，而且多数发版会新增包。如果在发版过程中满足这些条件，每个新包都会让发版停一次。

## 决策

发布分为两个阶段。**初始化**使每个包都能通过 OIDC 发布。**发版**负责构建和发布，不使用任何 npm token。dsh 的两个阶段都由 `release-publish.yml` 完成，vendor 由 `release-vendor-publish.yml` 完成。native 序列仍使用 `NPM_TOKEN` 发布。

### 初始化

[`oidc.ts`](../../../../scripts/release/oidc.ts) 实现以下步骤：

1. **检查。** 列出没有任何版本由 trusted publisher 发布的包。
2. **占位。** 用 `npm stage publish` 和 `npm-stage` environment 中的 stage-only token 创建缺失的包名，因为 OIDC 不能创建包名。npm 会公开一个空的 `0.0.0-stage`，并暂存上传的内容。
3. **授权。** 运行停在 `npm-publish` 审批处，由维护者在本地执行 `pnpm run release:oidc trust`。npm 只在交互式终端中要求 2FA，一次确认约可覆盖 80 个包。该命令从等待中的运行获取包列表和 workflow 文件名。
4. **激活。** 通过 OIDC 为每个包发布一个空的 `0.0.0-stage.N`，授权由此长期有效。

新包与存量包走同一条路径，只有新包需要第 2 步。编号 N 取自 registry，与仓库版本无关，因此可以从 environment 放行的任意分支或 tag 初始化。空版本低于所有已发布版本，并使用 `stage` dist-tag，所以默认的版本范围和发布通道不会选中它们。

### 发版

默认模式 `oidc-init-and-release` 先初始化待处理的包，再发布。`oidc-init` 在初始化后停止，使之后的发版无需停顿。`release` 只发布。构建和打包从不等待初始化；在每种模式下，只有 publish job 等待。该 job 在发布第一个包之前，会确认 npm 对每个包都接受它，因为授权在初始化之后仍可能被删除。npm 无法查询一份授权是否仍允许直接发布：如果有人把某份授权限制为只能 staged publishing，发版会在该包处失败，更换授权后重跑即可继续。

### 失败与重跑

进度只记录在 registry 上。每一步都会重新计算剩余的工作，因此重跑失败的 job 会从中断处继续，已完成的步骤不会再次写入。npm 自己会重试读取和发布，但从不重试 `stage` 与 `trust` 使用的 POST 请求，所以由脚本重试。达到每日新包名限额时，占位 job 失败，第二天重跑会创建剩余的包名。npm 接受后可能要几分钟才显示。占位 job 创建完所有新包名后统一等待一次，直到 npm 显示它们，因为 `trust` 要求包名已存在；它不占用发布队列。没有 job 会等待版本公开；在这几分钟内启动的运行会再次把该包列为待处理。

### 移动 dist-tag

`npm-dist-tag.yml` 把 dsh 各包的一个 dist-tag（通常是 `latest`）指向一个发布版本。它使用 stage-only token（npm 允许它移动 dist-tag），只需要一次 `npm-stage` 审批。目标版本是运行所在的 tag，也可以在输入中指定，因为早于该 workflow 的 tag 无法运行它。包列表从该版本的检出中读取。第一个 job 列出改动并标出降级；随后 [`dist-tag.ts`](../../../../scripts/release/dist-tag.ts) 按该版本自身的依赖关系移动，被依赖的包在前。审批同样适用于降级。该 job 与 publish job 共用队列，因为发版可能移动同一个 tag。

## 曾考虑的替代方案

**每次发版都通过 npm staged publishing 审批。** 它不需要逐包授权。但每批最多 100 个版本，dsh 每次发版要审批五批，而且同一批版本会按 npm 决定的顺序逐个公开。

**用单独的 workflow 初始化。** npm 在授权中记录 workflow 文件名，发版 workflow 仍会被拒绝。

**不发布空版本，由下一次发版验证授权。** 发版必须在 48 小时内进行，这会把每次初始化都与一次发版绑定。

**从本地检出的代码或从 npm 获取 `trust` 的列表。** 位于其他提交的检出会列出不同的包。npm 只能列出已占位的包，而存量包从不占位。

**通过 OIDC 移动 dist-tag。** npm 默认关闭这项权限，必须在 npmjs.com 上逐包开启，而 `npm trust` 无法设置它。

**从公开仓库发布。** 对 2026-07-15 之后创建、改名或转移的仓库，GitHub 签发的 OIDC subject 不可变，npm 会拒绝（[npm/cli#9969](https://github.com/npm/cli/issues/9969)），公开仓库正属于这种情况。

## 后果

- 没有新包的发版只需要一次审批，不需要登录 npm。有新包的发版还需要在本地执行一条命令并再审批一次，除非已提前初始化。
- npm 会把新包名的 `latest` 指向占位版本，而预发布版本不会移动它，因此在首个稳定版之前，不带版本号执行 `npm install <新包>` 会装到空包。发版不会逐包维护 `latest`，移动它需要单独、主动地运行一次。DSH 包之间依赖精确版本，不受影响。
- npm 逐包移动 dist-tag，因此在几分钟内各包会指向不同的版本。
- 每个包会保留一个或多个空版本，新包名会在首次发版之前公开。
- 重命名 workflow 文件或 `npm-publish` environment 后，每个包都要重新授权。重命名或转移仓库还会使它改用 npm 拒绝的 subject 格式。
- `npm-publish` 为初始化放行了分支。publish job 本身仍要求发版 tag。
- npm 不为私有仓库生成签名的构建 attestation，因此发布的包不带 attestation，npm 也不会比对 `repository` 与发布仓库。
- 只有第一个真正的新包才能验证 npm 是否接受用 stage-only token 创建缺失的包名。
