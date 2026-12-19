# Agent Note: Bash 与 PowerShell 共享单次命令执行逻辑

Status: implemented

[English](2026-12-14-share-local-shell-execution.md) | 中文

## 问题

Bash 和 PowerShell 需要遵循相同的命令启动和停止规则。分开实现时，两者对调用方取消、超时和进程失败的判定可能不一致。

## 决策

[LocalShellExecutor](../../../../packages/shell/shell-local/src/index.ts) 解析请求并提供子进程设置。两个提供方共用它的配置字段，各自选择可执行文件、参数和环境。只有 PowerShell 解析 `pwshPath` 并设置 UTF-8 输出。沙箱子类准备受限执行的参数并判定沙箱是否拒绝了操作。

[LocalShellExecutor.executeArgv](../../../../packages/shell/shell-local/src/index.ts) 负责单条命令直至结算。当 `onExpiry` 为 `'kill'` 时，异步准备与执行共用一个 deadline。执行器根据中止原因识别自己的定时器，在结算时记录停止原因。即使外层 deadline 使用相同的错误码，或调用方随后取消，结果也不会因此改变。

[子进程服务](../architecture/2026-07-28-portable-execution-world-consumers.zh.md) 管理进程范围。重载执行器时，正在运行的子进程仍由该服务管理。shell 工具负责任务登记、前台等待和结果渲染。持久终端需要跨命令保留状态，有独立的生命周期。

## 考虑过的替代方案

**将本地执行器作为服务定义包的子路径导出。** 这可以避免在加载主入口时就加载执行器，但包级对等依赖仍会要求所有使用方提供超时工具。

**让 PowerShell 继承 Bash 提供方。** 这样会让 Windows 组合依赖 Bash，PowerShell 也可能误用 Bash 的默认设置。

**合并工具。** 只提供一个工具名，模型就得猜测宿主接受哪种命令语法、路径格式和引号规则。

## 后果

命令生命周期的修复同时对两个提供方生效。新增的[共享执行器库](../../../../packages/shell/shell-local/README.zh.md) 需要单独发布，手动安装时也需要添加匹配的对等依赖（peer dependency）。仅导入服务定义时，无需加载本地实现及其超时依赖。

两个提供方依赖相同的取消和输出规则。沙箱测试让准备工作保持未完成，验证其延迟完成时的行为。真实的 Bash 和 PowerShell 进程用于验证参数解析、Unicode 输出、字节上限、spill 文件和资源清理。仅捕获参数无法验证这些效果。
