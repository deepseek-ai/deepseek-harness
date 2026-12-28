---
description: "用构建出的 dsh 恢复 npm 历史版本写入的原始会话，验证两轮新对话并按版本比较覆盖范围。"
---

# 测试会话升级

[English](README.md) | 中文

## 摘要

发布前，用当前检出的代码构建 dsh，再用 [npm 历史版本的录制样本](catalog/)检查升级。每个用例保留原始会话字节、关联日志、附件和示例项目文件。回放使用副本，两个独立进程必须能继续同一段对话。默认检查使用本地回环端点，无需 API 密钥。

## 目录

- [运行检查](#run)
- [查看覆盖报告](#report)
- [继续对话](#chat)
- [录制用例](#record)
- [生成混合操作序列](#fuzz)
- [开发备注](#dev-note)

-----

<a id="run"></a>
## 运行检查

在 macOS 或 Linux 上使用仓库指定的 [Node 和 pnpm 版本](../../../../docs/development.zh.md)、Bash 和 DSH 沙箱依赖。从仓库根目录安装依赖。构建前即可运行 `verify` 和 `inspect`。回放、聊天或用 SDK 客户端录制前需要先构建当前检出的代码。

```sh
pnpm install --frozen-lockfile
pnpm run session:upgrades verify
pnpm run build:artifacts
pnpm run session:upgrades replay
```

用 `--version 0.1.3-alpha.2` 选择一个 npm 写入版本，或用 `--case` 指定用例目录名。所有命令默认使用 [catalog/](catalog/)。如果用 `--catalog` 在其他地方录制，后续每条命令都要传入同一目录。用 `inspect` 输出原始 JSONL，包括打包的记录行，每个会话都有自己的头记录。

```sh
pnpm --silent run session:upgrades inspect --case 0.1.1-rc.1-denied
pnpm run session:upgrades replay --case 0.1.0-rc.2-files
pnpm --silent run session:upgrades replay --html upgrades.html --json > upgrades.json
```

用 `--help` 或 `-h` 查看全部选项。`--json` 适用于 `record`、`verify` 和 `replay`。无密钥回放默认一次运行一个用例。`--jobs 4` 可以并发运行四个用例，报告仍按样本集顺序排列。`inspect` 和 `chat` 需要用例 ID，且不能同时指定版本筛选。

`verify` 检查哈希、写入版本、格式头、子会话关联、按顺序记录的工具结果、附件和工作区内容。[离线测试](catalog.spec.ts)还会运行当前的严格解析器。完整回放用 SDK profile 启动构建出的 `apps/cli/lib/bin.js`。指定预设时使用 `sdk-preset`，纯 JSONL 用例使用 `sdk-minimal`。自动审核需要加载对应插件。SDK 按原 ID 打开会话并迁移工作目录。如果仍选中其他执行主机或缺少最终工作树，回放会在启动前停止。主机和工作树场景均在录制结束前切回本地项目。同级会话或独立工作进程的根会话会单独测试能否继续对话。子会话日志随父会话一起检查。

本地端点检查历史项目代号、消息顺序、工具调用与结果、任务通知、卸载的图片和压缩后保留的上下文。除没有本地文件工具的聊天预设外，读取端必须通过工具读取 `checkpoint.txt` 中的新字节。下一个进程必须能看到第一轮回复并回忆新的检查点。每轮完成的回答都必须持久化。程序会检查已提交的前缀、旧代文件是否保持原样、权限设置、预设和轮次结果。如果在第一轮开始前拒绝恢复，会话文件必须保持不变。

-----

<a id="report"></a>
## 查看覆盖报告

用 `verify` 或 `replay` 的 `--html` 选项指定新文件名。[PR 工作流](../../../../.github/workflows/session-upgrades.yml)在样本集和所列读取端路径发生变化时发布 `session-upgrade-coverage`。下载产物，离线打开 `index.html`。选择版本或单元格即可查看用例和重试命令。**Removed** 列出最新入选标签中已不存在的工具。

覆盖范围按入选版本的并集统计。只有在声明该工具的版本中取得成功结果才计入工具覆盖。工具名末尾的 `!` 表示历史调用失败，`?` 表示写入进程在收到结果前停止。两种情况都可能通过回放。[标签清单](releases.json)来自工具目录、已知事件类型、应用包和预设文件。[覆盖测试](report.spec.ts)要求每个声明的名称都有样例。工具模式包括`native`、`code`、`both` 和 `ptc`。其他机制包括 Ralph 交接、并行工作流、目标自动续轮、子智能体树、团队通信、会话分支、回退、钩子、审批、定时任务和后台任务。报告从日志读取工具模式和并行调用，从启动方案读取写入端 profile 和委派提供方名称。灰色单元格表示该版本没有相应样本。

发布前，即使没有路径变化触发可选工作流，也要用待发布代码构建的版本运行全量无密钥回放。两个 `0.1.1-rc.1` 录制样本覆盖 `permission/preset.origin`，拒绝这个字段的读取端会在这两个用例上失败。用 `replay --version 0.1.1-rc.1` 单独检查默认选择和显式选择。

程序会检查全部选中用例，只要有用例失败就以非零状态退出。仅全量离线验证或全量无密钥回放还会拒绝未登记的目录。文本输出包含失败阶段和重试命令。使用 `--json` 时，在结果的 `reason` 和 `retry` 字段查看。每个通过验证的用例都列出根会话的 `sessionId`、写入版本 `writerVersion`、日志数量、工具、机制和物理事件。仅回放报告包含构建出的候选版本 `candidate`。用 `pnpm --silent` 避免失败时 pnpm 的诊断信息混入重定向的 JSON。

-----

<a id="chat"></a>
## 继续对话

构建后，在启动环境设置 `DEEPSEEK_API_KEY`。真实模型命令会将密钥、选中的对话和新提示发往该版本的默认 DeepSeek 端点或已设置的 `DEEPSEEK_BASE_URL`。请检查端点是否可信，请求可能产生费用。程序拒绝保存包含本次密钥或自定义端点主机名的录制样本。程序隔离主目录和项目，关闭遥测和可选的会话日志上传，不从日常使用的 DSH 主目录复制凭据。真实聊天可按保存的权限使用工具。请只使用可信的样本集。

```sh
pnpm run session:upgrades replay --live
pnpm run session:upgrades chat --case 0.1.0-rc.2-files
```

除非指定具体用例，真实模型回放会为每个已发布的格式选择一个用真实模型录制的会话。检查包括两次回忆、回复持久化和重启。它要求模型只回答文本，跳过本地请求检查和文件读取测试。聊天时，可以询问编辑后选择了哪个调查区域。发送 EOF（Ctrl+D）即可丢弃副本。

-----

<a id="record"></a>
## 录制用例

[录制方案](scenarios.ts)从 `0.1.0-rc.2` 开始，另含写入 V2 的 `0.1.3-alpha.2`。没有发布过 V1 写入版本。参见[历史格式](../../../../docs/persistence-changes/historical-formats/README.zh.md)和 [npm 版本列表](https://www.npmjs.com/package/@deepseek-ai/dsh?activeTab=versions)。请使用新目录。录制需要访问 npm 注册表，V2 写入端的 `fs-ext` 锁还需要 Python 和 C++ 工具链。

```sh
sample=$(mktemp -d)
pnpm run session:upgrades record --case 0.1.3-alpha.2-fork --catalog "$sample"
pnpm run session:upgrades replay --case 0.1.3-alpha.2-fork --catalog "$sample"
```

`record` 选择脚本驱动的任务。`record --live` 选择真实录制任务并将 API 密钥传给历史 CLI。[安装程序](writers.ts)按发布时间限制依赖解析，禁用 npm 安装脚本，重新构建 V2 锁绑定并检查已安装的 DSH 版本。已发布的 CLI 执行调用并写入每份日志。本地测试服务提供模型响应、外部数据和测试账号。录制端通过一次重命名发布完整目录。强制终止后若留下 `.recording-` 目录，请在清理前检查。子进程输出超限时仅保留已捕获的前缀。中断用例在工具执行期间或工具结果进入下一次请求后停止进程。

仅录制需要对应的可选软件。浏览器用例使用临时配置启动 Chrome（可用 `DSH_TEST_CHROME` 指定可执行文件），PowerShell 使用 `pwsh`（可用 `DSH_TEST_PWSH_DIR` 指定所在目录），Office 用例使用 LibreOffice 和 PDF 渲染工具。早期的 `followup_task` 用例从匹配的本地 Git 标签 `dsh-v0.1.0-rc.8` 加载两个未发布到 npm 的私有团队插件。[适配器](fixtures.ts)在编译前检查源文件列表和 Git 对象 ID。CLI、循环、工具注册表和会话写入端均来自 npm。

扩展样本集时，添加包含合成数据、预期事件、结果和最终文件的场景。检查解码后的日志和文件是否含有隐私数据，回放用例，再加入整个目录。每个 `case.json` manifest（元数据清单）记录 CLI、会话和 JSONL 包的 npm 完整性值。禁止替换已录制的文件代次。将这些输入与[归一化快照](../../../../snapshots/AGENTS.md)分开存放。新增写入版本时，获取对应标签，运行 `node --import tsx/esm apps/cli/tests/session-upgrades/collect-releases.ts` 重新生成清单。更新 `releases.json` 前先审查输出。本地标签齐全时，用同一命令加 `--check` 检查清单是否与标签一致。

-----

<a id="fuzz"></a>
## 生成混合操作序列

在支持的写入版本后加上 `-mix-` 和十二位小写十六进制数字。[种子](fuzz.ts)决定路径、并行调用、权限、恢复方式和五步基于当前文件内容的操作。同一种子可复现录制方案，ID 和时间戳会变化。新种子在审查前保留在临时样本集中。

```sh
sample=$(mktemp -d)
id=0.1.3-alpha.2-mix-5b066300040b
pnpm run session:upgrades record --case "$id" --catalog "$sample"
pnpm run session:upgrades replay --case "$id" --catalog "$sample"
```

<a id="dev-note"></a>
## 开发备注

无。
