# 运行 Desktop 成品对话冒烟测试

[English](README.md) | 中文

在 Windows x64、Linux x64 或 macOS arm64 上使用一次性的图形会话用户账户。Windows 测试会运行当前用户的安装程序，可能更新已有安装及其注册表项。应用可能注册协议处理程序，并在文档目录下创建默认工作区。测试完成后可丢弃测试账户或虚拟机。

用 `pnpm install --frozen-lockfile` 安装仓库依赖，用 `pnpm run build:artifacts` 构建工作区包。登录 GitHub CLI，确保账户有权读取仓库的 Actions 构建产物。Linux 需要启用 XDG 文档目录（`xdg-user-dir DOCUMENTS` 应返回与用户主目录不同的路径），并提供图形显示。使用虚拟显示时运行以下命令。

```sh
xvfb-run -a pnpm --dir apps/desktop test:packaged-chat --run <linux-package-run-id> --attempt <build-attempt>
```

Windows 和 macOS 从 `pnpm` 开始执行同一条命令。指定与本机操作系统对应的打包 run，以及**生成该安装包**的构建 attempt。单独重跑上传 job 时，产物名仍包含原构建的 attempt。

命令会校验 workflow，选择一个未过期的安装包产物，核对 SHA-256 摘要，并用新配置目录启动应用。测试从新会话输入框发送唯一消息。通过时，本机 mock 必须收到匹配的用户消息，提交消息的窗口必须在可见的助手消息正文中显示完整预期回复，流式生成已结束，输入框恢复可编辑。命令打印所选 artifact ID，失败时返回非零退出码。

[测试入口](../../../web/tests/packaged-desktop/smoke.mjs)在回环地址启动仓库已有的[模型 mock server](../../../../packages/test-support/llm-mock-server/README.zh.md)，并将 endpoint 传给应用。通过 `--output-dir <directory>` 指定证据根目录，默认使用系统临时目录。每次运行生成独立子目录，`report.json` 记录平台、构建 run 和 attempt、各阶段耗时（毫秒）、结果及错误阶段。成功或失败时，只要窗口可用，就在清理前将窗口截图保存为同目录的 `window.png`。

在 Actions 手动运行 [Manual packaged Desktop smoke](../../../../.github/workflows/desktop-package-smoke.yml)，选择平台并输入打包 run 和 attempt。job 汇总提供证据 artifact 的下载链接，保留期为 7 天。若未取得窗口截图，workflow 会截取明确标注的诊断页并保存为 `diagnostic.png`。本地运行的证据目录由操作者或操作系统清理。
