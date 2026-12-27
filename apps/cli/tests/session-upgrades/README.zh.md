---
description: "用构建出的 dsh 打开 npm 历史版本写入的原始会话，验证用户在重启后仍能继续对话。"
---

# 测试会话升级

[English](README.md) | 中文

## 摘要

用当前检出的代码构建 dsh，再用[样本集](catalog/)检查发布前的升级问题。每个用例都包含由已安装的 npm 历史版本生成的对话、所需文件和每个文件的校验和。回放使用副本，在两个独立进程中各运行一轮。默认使用本地模型端点，无需 API 密钥。

## 目录

- [运行检查](#run)
- [继续对话](#chat)
- [录制用例](#record)
- [开发备注](#dev-note)

-----

<a id="run"></a>
## 运行检查

在 macOS 或 Linux 上使用仓库指定的 [Node 和 pnpm 版本](../../../../docs/development.zh.md)。从仓库根目录安装依赖并构建候选版本，然后再回放。样本集包含 POSIX 路径和使用 Bash 的示例。

```sh
pnpm install --frozen-lockfile
pnpm run build:artifacts
pnpm run session:upgrades verify
pnpm run session:upgrades replay
```

`verify` 检查用例清单、文件哈希、写入版本、格式头、子会话关联、附件字节、工具结果和工作区内容。工具名末尾的 `!` 表示录制时该工具调用失败。用 `--version 0.1.3-alpha.2` 选择一个写入版本，或用 `--case` 指定一个用例的目录名。用 `inspect` 查看原始 JSONL，其中包括打包的记录行。每个会话都以自己的头记录开头。

```sh
pnpm --silent run session:upgrades inspect --case 0.1.1-rc.1-denied
pnpm run session:upgrades replay --case 0.1.1-rc.1-denied
pnpm --silent run session:upgrades replay --json > upgrade-results.json
```

`replay` 启动构建出的 `apps/cli/lib/bin.js --profile sdk`，按原根会话 ID 恢复，并通过 SDK 迁移工作目录。本地端点检查压缩上下文后仍应可见的历史项目代号、助手回答、工具调用和结果。候选版本必须在该工作区读取新文件，提交回答，并在重启后回忆起新的核对码。检查会比对持久化的轮次结果和原始字节。旧版本文件必须保持不变。在同一版本文件中追加记录时，原有字节前缀必须保持不变。

用例失败时，程序会输出错误和复现命令。程序继续运行其余选中的用例，若有用例失败或样本集中有未登记的条目，则以非零状态退出。JSON 报告包含候选版本、会话 ID、实际观察到的工具名和物理事件类型。使用 `pnpm --silent`，避免失败时 pnpm 的诊断信息混入重定向的 JSON。[离线测试](catalog.spec.ts)单独检查录制数据，不依赖读取端的兼容性。完整回放是独立的发布检查。

-----

<a id="chat"></a>
## 继续对话

运行下列命令前，在启动环境中设置 `DEEPSEEK_API_KEY`。它们会将密钥、选中的对话和新提示发送给该版本默认的 DeepSeek 端点。若设置了 `DEEPSEEK_BASE_URL`，则发往该地址。请确认所配置的端点可信。请求可能产生费用。每次调用都使用临时主目录和项目，并关闭遥测和可选的会话日志上传。程序不会从日常使用的 DSH 主目录复制凭据。

```sh
pnpm run session:upgrades replay --live
pnpm run session:upgrades chat --case 0.1.0-rc.2-files
```

除非指定用例，真实 API 回放会为每个已发布的格式选择一个用真实模型录制的会话。它先让 DeepSeek 回忆原始代号，再回忆新的核对码。聊天时，可以询问编辑后选择了哪个调查区域。发送 EOF（Ctrl+D）即可结束对话并丢弃副本。真实聊天可以按保存的权限运行工具。仅使用可信样本集。

-----

<a id="record"></a>
## 录制用例

[场景清单](scenarios.ts)为从 `0.1.0-rc.2` 开始的 npm 版本分配任务。V2 写入版本为 `0.1.3-alpha.2`。没有发布过 V1 写入版本。参见[历史格式](../../../../docs/persistence-changes/historical-formats/README.zh.md)和 [npm 版本列表](https://www.npmjs.com/package/@deepseek-ai/dsh?activeTab=versions)。中断和上下文溢出用例覆盖每个已发布的格式。其他用例分布在不同版本，覆盖工具使用、失败、权限、规划、子会话、附件和已移除的工具。

使用空目录重新生成待审查的样本。本示例需要访问 npm 注册表，并使用 Python 和 C++ 工具链构建 V2 写入端的 `fs-ext` 锁。

```sh
sample=$(mktemp -d)
pnpm run session:upgrades record --case 0.1.3-alpha.2-fork --catalog "$sample"
pnpm run session:upgrades replay --case 0.1.3-alpha.2-fork --catalog "$sample"
```

`record` 默认选择脚本驱动的用例。`record --live` 选择使用真实模型的用例，并将 API 密钥传给历史版本的 CLI。[安装程序](writers.ts)按发布时间限制 npm 依赖解析，禁用安装脚本，仅重新构建 V2 所需的锁绑定。它会在启动前检查已安装的 DSH 版本。历史版本的 headless 或 SDK profile 执行工具并写入日志。本地模型响应驱动脚本指定的调用，包括触发重试和溢出的响应。中断用例在下一次请求收到工具结果后停止进程。

要扩展样本集，请添加场景，并列出预期事件、工具结果和最终文件。使用合成数据。检查解码后的录制内容和工作区是否含有隐私数据，回放用例，再将包含 `case.json` 的整个目录加入样本集。每份清单都记录 CLI、会话和 JSONL 包的 npm 完整性值。程序不会覆盖已有的用例目录。这些物理输入与[归一化会话快照](../../../../snapshots/AGENTS.md)分开存放。

<a id="dev-note"></a>
## 开发备注

无。
