---
kind: upgrade-guide
description: "自动电脑操作提供方改为加载预先构建的辅助程序，仍接受但忽略 sourceSigning 和 buildTimeoutMs 配置。"
---

# 从源码启动 DSH 前先构建自动电脑操作辅助程序

[English](guide.md) | 中文

## 变更

以前，从源码运行时，macOS 和 Windows 提供方会在启用时编译原生辅助程序。现在，提供方加载构建时选定的辅助程序。安装版仍使用随包分发的辅助程序。提供方不再使用 `buildTimeoutMs` 和 macOS 的 `sourceSigning` 设置。`@deepseek-ai/dsh-cua/native-build` 不再导出 `buildNativeExecutable`。

## 迁移

1. 已有配置中的 `buildTimeoutMs` 和 `sourceSigning` 可以保留，两者均不影响预构建的辅助程序。如需自定义构建超时，请对构建命令设置时限。安装版和显式指定 `helperPath` 的用户无需调整签名。
2. 在 macOS 上开发时，把 `sourceSigning.identity` 和 `sourceSigning.keychain` 分别移到构建环境变量 `DSH_CUA_SIGNING_IDENTITY` 和 `DSH_CUA_SIGNING_KEYCHAIN`（绝对路径）中。各个 worktree 复用同一张证书。使用临时签名时，两者都不设置。macOS 的 `official` 构建需要同时设置这两个变量并提供 Developer ID Application 证书，详见 [macOS 提供方](../../../../packages/computer-use/cua-macos/README.zh.md#use-this-package)。
3. 在源码仓库根目录运行 `pnpm run build:artifacts`。只需重新构建辅助程序时，运行 `pnpm run build:native-cua`。如果插件调用了 `buildNativeExecutable`，请改为在启动前单独构建。Linux 不构建 Windows 辅助程序；在 WSL 中显式挂载 Windows 提供方时，请将 `helperPath` 设为已有可执行文件的绝对路径。
4. 开启自动电脑操作，重启 DSH，确认权限页显示当前平台的权限状态。如果构建时设置了 `DSH_SKIP_CUA_HELPER_BUILD=1`，请先取消设置并重新构建辅助程序，或指定 `helperPath`。
