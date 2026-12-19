---
description: "用独立 HTML 差异报告评审单个 PR 或逐层查看整个堆栈。"
---

# 评审工作台

[English](README.md) | 中文

## 概要

每次打开一个 PR（Pull Request），按文件分组或接口筛选差异，并从声明跳转到源码。报告基于 Git 对象和语法分析生成，不向模型发送代码。

## 生成报告

在仓库根目录运行 `pnpm install`，再用 `gh auth login` 登录。将示例编号替换为 PR 编号。在本地打开生成的 `review-123.html`。

```sh
pnpm review 123 --fetch
pnpm review 123 --single --fetch -o review-123.html
pnpm review --stack 456 --fetch
pnpm review 123 --base origin/master --head HEAD
```

输入堆栈中任一 PR 的编号即可定位到该层。加上 `--single` 只查看这个 PR。按堆栈编号查找可能需要翻阅多页。每层都从各自的合并基点开始比较。同时指定 `--base` 和 `--head` 时，编号只用作标签，命令可离线运行。

用 `--repo PATH` 指定其他克隆或裸仓库，用 `--worktree PATH` 指定关联工作树，用 `--github OWNER/REPO` 指定 GitHub 仓库。只有 `--fetch` 会从匹配的 origin 下载缺少的提交。本地改动和暂存内容不参与比较。

## 查看依据

每个路径只属于一个文件组。接口筛选结果可以重叠。**Public API** 追踪显式 TypeScript 声明和本地重导出。Typert 生成的导出项链接到包的源码入口。**View diff** 打开原始差异。推断类型和运行时兼容性仍需人工判断。

**Tool schemas** 比较工具目录、录制的工具、共享引用和原生操作。**Persistence** 追踪会话清单中发生变化的节点，按根和摘要匹配决策。源码链接指向候选位置。生成器不运行插件、迁移或测试。重复编辑和测试标题字面量来自语法匹配。

**Incomplete analysis** 横幅列出受影响的部分。无法定位源码时，请查看完整差异。零表示在已检查的输入中没有匹配项。二进制文件仅显示元数据。

## 从命令行发布

```sh
pnpm review 123 --fetch --publish
```

有 PR 写权限时，这条命令会更新你在指定 PR 上的 `review-workbench` 产物。它会核验两端的提交、关联的最新提交和上传的 HTML。Git 统计不一致时不上传。发布失败时保留本地文件。写入结果不明确时，请先查看 PR 再重试。

每位评审者可在 GitHub 个人菜单启用 **Feature preview → Pull Request Artifacts**。刷新 PR 后打开 **Artifacts → review-workbench → Preview**。只预览来自可信来源的 HTML。GitHub 显示无脚本报告，本地文件还支持搜索和直接跳转。

## 测试查看器

```sh
pnpm exec vitest run scripts/review-workbench
pnpm --filter @deepseek-ai/dsh-review-workbench exec playwright install chromium
pnpm --filter @deepseek-ai/dsh-review-workbench run test:browser
```

测试使用临时仓库和模拟的 GitHub 响应。HTML 内含 Lucide 图标的许可声明。
