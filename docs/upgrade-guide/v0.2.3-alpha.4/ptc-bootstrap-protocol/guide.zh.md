---
kind: upgrade-guide
description: "通过 launch.bootstrapPath 配置的自定义 Node PTC bootstrap 必须从协议 5 升级到协议 6。"
---

# PTC bootstrap 协议 6

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-ptc-runtime-node` 中的 `PROGRAM_PROTOCOL_VERSION` 从 `5` 升至 `6`，用于在 `ProgramBootData` 中传递可选字段 `disableNodeApi?: boolean`。`ProgramWorker` 会在分派程序代码前拒绝声明协议 `5` 及更早版本的 bootstrap，并报错 `bootstrap protocol mismatch; upgrade launch.bootstrapPath with the host`。随宿主一同打包的 bootstrap 会自动同步更新；独立部署的 bootstrap（包括自定义 `launch.bootstrapPath` 脚本以及单独安装的 SSH helper 可执行文件）不会随宿主更新，必须替换为匹配协议 `6` 的产物。

## 迁移

1. 如果配置了 `launch.bootstrapPath`，请在该执行环境中重新部署匹配版本的 `@deepseek-ai/dsh-ptc-runtime-node` bootstrap（`lib/process.js` 或 `lib/persistent-process.js`）及其依赖。
2. 如果使用了单独安装的 SSH helper 可执行文件（`dsh-ssh`），请使用匹配版本重新构建并安装该 helper，使其内嵌的 `@deepseek-ai/dsh-ptc-runtime-node/process` bootstrap 声明协议 `6`。
3. 如果维护了自定义协议实现，请在 `ProgramBootData` 中支持 `disableNodeApi?: boolean` 并在 `ready(version)` 中声明协议 `6`。
4. 在更新后的部署中运行一次 PTC 程序，确认不会出现 `bootstrap protocol mismatch` 错误。
