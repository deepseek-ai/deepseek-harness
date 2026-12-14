# Agent Note: Bash 与 PowerShell 共享单次命令执行逻辑

Status: proposed

[English](2026-12-14-share-local-shell-execution.md) | 中文

## 问题

两个本地 shell 提供方各自实现了相同的 deadline、输出游标、spill 文件大小限制和子进程结算逻辑。修复取消操作的问题时，两处都要修改。如果漏改一处，同一次超时在一个平台上可能被报告为命令失败，在另一个平台上却被报告为取消。

## 提案

由 [executeLocalCommand](../../../../packages/shell/shell-local/src/local.ts) 管理单条命令的生命周期，异步准备阶段也受调用方的 deadline 约束。提供方管理的进程范围仍由 `ctx.subprocess` 负责。两个插件共用一组[工作目录和预算字段](../../../../packages/shell/shell-local/src/index.ts)构建各自的 schema，PowerShell 另加 `pwshPath`。各插件仍自行选择可执行文件、命令参数和终端环境。各自的沙箱子类仍负责准备受限执行所需的参数，并判定沙箱是否拒绝了操作。

[本地执行器基类](../../../../packages/shell/shell-local/README.zh.md)单独依赖 Schemastery 和超时工具。仅仅读取命令结果或提供其他执行方式的插件仍可以单独加载 `dsh-shell`。代价是需要额外发布一个包。

原型只共享到进程句柄这一层。任务准入、前台命令超时后转入后台以及结果渲染仍由 `bash` 和 `pwsh` 工具负责。后续可先检查 Bash 处理远程任务的路径，再考虑共享这些操作。持久终端的管理方和销毁时机均与单次命令不同。

## 考虑过的替代方案

**将本地执行器作为服务定义包的子路径导出。** 这可以避免在加载主入口时就加载执行器，但包级对等依赖仍会要求所有使用方提供超时工具。

**让 PowerShell 继承 Bash 提供方。** 这样会让 Windows 组合依赖 Bash，PowerShell 也可能误用 Bash 的默认设置。

**合并工具。** 只提供一个工具名，模型就得猜测宿主接受哪种命令语法、路径格式和引号规则。

## 验收标准

- 分别运行两个 shell 的本地和沙箱提供方测试套件。对比命令参数边界、Unicode 输出、各输出流的限制、增量读取、超时与调用方中止的区分，以及提供方失败时的行为。
- 确认准备期间取消命令后，即使准备工作稍后完成，命令也不会启动。后台子进程必须在执行器重载后继续运行，并在子进程服务执行 dispose（资源释放）时退出。
- 发布前在 Windows 上用真实的 PowerShell 进程测试，在 POSIX 系统上用真实的 Bash 进程测试。

## 风险

共享实现中的错误会同时影响两种 shell。PowerShell 必须保留设置编码的前置语句，也不能沿用 Bash 对 `TERM` 的覆盖设置。在任何平台上都能通过捕获 spawn 参数检查这两项设置，但只有在 Windows 上实际启动进程，才能验证原生参数解析和输出解码。
