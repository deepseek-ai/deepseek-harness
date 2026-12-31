---
description: "用独立 HTML 差异报告评审单个 PR 或逐层查看整个堆栈。"
---

# 评审工作台

[English](README.md) | 中文

## 概要

每次打开一个 PR（Pull Request），按文件分组或接口筛选差异，并从声明跳转到源码。查看器采用高对比度浅色主题。报告基于 Git 对象和语法分析生成，不向模型发送代码。

## 生成报告

在仓库根目录运行 `pnpm install`，再用 `gh auth login` 登录。将示例编号替换为 PR 编号。在本地打开生成的 `review-123.html`。

```sh
pnpm review 123 --fetch
pnpm review 123 --fetch --reviewers reviewers.json
pnpm review 123 --with-stack --fetch -o review-123.html
pnpm review --stack 456 --fetch
pnpm review 123 --base origin/master --head HEAD
```

输入 PR 编号时只加载该 PR。显式指定 `--single` 也有同样的效果。加上 `--with-stack` 可分析堆栈的全部层并打开指定成员。使用 `--stack` 加堆栈编号可从底层开始。查找堆栈可能需要翻阅多页 GitHub 结果。每层都从各自的合并基点开始比较。

用 `--repo PATH` 指定其他克隆或裸仓库，用 `--worktree PATH` 指定关联工作树，用 `--github OWNER/REPO` 指定 GitHub 仓库。只有 `--fetch` 会从匹配的 origin 下载缺少的提交。本地改动和暂存内容不参与比较。 同时指定 `--base` 和 `--head` 时，PR 编号只用作标签。离线比较无需远程仓库。指定 `--github` 可加入 GitHub 链接。

## 查看依据

本地筛选时，从对应的 Actions 运行记录中下载并解压 **workbench-reviewers** 产物，把其中的 `reviewers.json` 传给 `--reviewers`。文件由路径和登录名列表配对组成，例如 `[["src/a.ts", ["alice", "bob"]], ["docs/a.md", []]]`。所选 PR 的每条变更路径都要列出且只能出现一次，重命名须包含新旧路径。不传此选项时，本地查看器不显示评审人筛选器。

在 **Reviewer** 下选择 GitHub 登录名，查看该评审人的文件。文件树、文件分组、搜索和前后跳转都遵循当前选择。选择 **Unassigned** 查看没有列出评审人的文件，选择 **All files** 清除筛选。切换 PR 或打开面向整个 PR 的分析也会清除筛选。在不执行脚本的静态预览中，从 **Entire PR** 标签上方选择评审人。

同一文件可以出现在多位评审人的列表里。重命名同时匹配新旧路径。已知 PR 作者时，报告会从评审人中排除作者。筛选只改变当前显示的补丁，HTML 仍包含完整差异。查看器不发送评审请求，也不影响审批和合并条件。

侧栏默认隐藏空文件组。勾选 **Show empty groups** 即可显示。**Public API** 和 **Test titles** 分别展示所有匹配文件的声明或测试标题。文件树会随阅读位置高亮当前文件。选择文件即可跳转，也可以用上下箭头按文件树顺序切换文件。

在当前文件组和评审人筛选范围内，每种重复修改默认只展示一份。新增和删除的行、顺序和变更分段必须相同，周围的上下文可以不同。在文件树中选择路径可展开该文件的差异，也可勾选重复补丁选项展开全部副本。文件数包含已折叠的文件。

连续多层目录中，如果每层仅包含一个可见子目录，就会合并为一行，例如 `packages/client`。即使目录中只有一个文件，该文件也会单独显示一行。展开或收起文件树中的目录不会隐藏阅读区中的变更。

**Config & tooling** 包括工作区包清单和构建脚本。**Locale** 包括语言 JSON 文件和 `locales.ts` 等 TypeScript 词典模块。这些模块的公共导出仍会显示在 **Public API** 中。**Media** 包括图片、音频、视频和字体。测试夹具中的包清单和媒体文件仍归入 **Tests**。

查看器从 Git 版本中读取并渲染 SVG 图片。修改过的图片会展示变更前后的版本。展开 **SVG source diff** 可查看源码差异。每张不同的图片只在 HTML 中嵌入一次，查看器不加载外部图片资源。

**Tests** 包括测试驱动代码、回放环境配置和工作区初始文件。**Expected output** 包括录制的会话、快照清单和预期结果。例如，`*.expected.e2e.ts` 测试和对应的预期文本分别出现在这两个组中。

每个路径只属于一个文件组。接口筛选结果可以重叠。**Public API** 追踪显式 TypeScript 声明、解构绑定和本地重导出。Typert 生成的导出项链接到包的入口。交互式查看器中的 **View diff** 打开原始差异。静态预览中的 **View context** 展开相邻代码。推断类型和运行时兼容性仍需单独检查。

**Public API** 视图只显示一次未改动的行。减号标记删除行，加号标记新增行。单行替换时，较深的底色标出变动的词。源码链接仍指向 Git 中的原始行号。查看器完整显示新增或删除的声明。增删合计超过 256 行时，查看器完整显示两版签名。两行合计超过 4,096 个字符或词级增删超过 256 次时，查看器跳过词级高亮。

**Tool schemas** 比较工具目录、录制的工具、共享引用和原生操作。源码链接指向候选位置。生成器不运行插件、迁移或测试。重复编辑和测试标题字面量来自语法匹配。

**Persistence** 对每对匹配的具名会话对象只展示一次新增和删除的属性。标为 **Unchanged** 的属性在当前对象的两个版本中定义相同，但在其他对象上发生了变化。展开事件即可查看各字段路径和清单差异。其他变更（包括无法匹配的联合类型分支）直接显示在对应的根下。已记录的兼容性决策链接到根和变更后摘要均匹配的确认记录。

**Incomplete analysis** 横幅列出受影响的部分。无法定位源码时，请查看完整差异。零表示在已检查的输入中没有匹配项。二进制文件仅显示元数据。

单条 Git 命令输出超过 256 MiB 时停止生成。如果任一版本的编译输入超过 4096 个源文件或 32 MiB，则跳过两侧的源码分析。替换分析跳过超过 4096 个字符或 256 次词元编辑的行对。报告会标明这些跳过的分析和非 UTF-8 输入。Node 发起网络请求时，`REVIEW_NETWORK_TIMEOUT_MS` 默认为 120000。

## 从 GitHub Actions 运行

创建、重新打开 PR，向 PR 推送提交或更换目标分支时，GitHub 会刷新报告。变基或强制推送后，只针对最新提交生成一份报告。草稿和堆栈中的各层 PR 都适用。编辑标题或描述不会发布报告。发布结果不影响合并。

PR 分支包含 #10803 的合并提交后，工作流才会自动运行。旧分支可以通过变基启用。已有 PR 不批量补发报告。把仓库变量 `REVIEW_WORKBENCH_MODE` 设为 `off` 可暂停自动运行。取消设置或设为 `report` 可启用自动运行。

[发生合并冲突时，GitHub 会跳过常规 PR 工作流](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)。由于 GitHub 可能将 PR 的令牌权限限制为只读，试运行期间，来自 fork 或 Dependabot 的 PR 也需要手动发布。同仓库的其他机器人仍按常规条件自动运行。

要为这些 PR 生成报告、重试失败的上传，或在暂停自动运行期间刷新报告，请在默认分支打开 **Actions → Review workbench → Run workflow**，输入一个处于打开状态的 PR 编号。PR 的最新提交必须包含生成器。手动运行前，请检查 PR 中的生成器及其依赖。

```sh
gh workflow run review-workbench.yml -f pull_number=123
```

默认情况下，独立任务用只有 `deepseek-harness-check` 仓库内容读取权限的 GitHub App 令牌加载当前评审领域。所有变更路径都按领域中明确列名的评审人匹配，不应用免审条件，也不包含仅由通配符推荐的人。任务只将路径和匹配到的 GitHub 登录名存入保留一天的 Actions 产物。若查询失败，工作流会报告失败，并尝试发布不含评审人筛选器的完整比较。

[工作流](../../.github/workflows/review-workbench.yml) 以只读权限运行 PR 最新提交中的生成器。每次只比较一个 PR。符合条件的分支缺少生成器时，生成会失败。使用报告前请检查生成器的改动。报告取决于 PR 作者提交的代码。

核验通过后，在 Actions 运行摘要中查看报告链接。生成摘要列出改动文件数、HTML 字节数、生成耗时和分析警告数。生成耗时不包括检出、安装和发布。

另一台运行器使用默认分支中的发布程序核对 PR 最新提交、目标分支名称、合并基点和差异统计。手动和自动发布的写入操作按 PR 排队。只要四项一致，目标分支可以包含其他新提交。发布程序读回并核对产物编号、关联提交和完整 HTML。这些检查不能确定分析结论是否准确。工作流指定 Actions 中间产物的保留期为一天。

分析不完整时，工作流会发布带警告的报告并将本次运行标记为失败。写入前发现 PR 已关闭、比较结果有变或预览无效时，不上传报告。写入失败后请先查看 PR 再重试。此工作流不影响合并。

## 从命令行发布

```sh
pnpm review 123 --fetch --publish
```

有 PR 写权限时，`--publish` 会按名称更新当前账号的 `review-workbench` 产物，也可以发布到已关闭或已合并的 PR。命令行同时保留本地文件。比较结果不一致时不发布。分析有警告时，上传成功后打印链接并以非零状态退出。请先查看 PR 再重试。不同账号上传的产物可能分别显示。[GitHub 产物 API](https://docs.github.com/en/rest/pulls/artifacts)

按 [GitHub 的说明](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/adding-artifacts-to-a-pull-request) 启用 **Feature preview → Pull Request Artifacts**。刷新 PR 后打开 **Artifacts → review-workbench → Preview**。只预览来自可信来源的 HTML。上传的文档含有提供搜索和导航功能的内联脚本，也为禁用脚本的查看器提供静态内容。

## 测试查看器

```sh
pnpm exec vitest run scripts/review-workbench
pnpm --filter @deepseek-ai/dsh-review-workbench exec playwright install chromium
pnpm --filter @deepseek-ai/dsh-review-workbench run test:browser
```

测试使用临时仓库和模拟的 GitHub 响应。HTML 内含 Lucide 图标的许可声明。 这个私有工作区包属于仓库工具，使用独立版本，不随 DSH 版本系列发布。
