---
kind: upgrade-guide
description: "自动电脑操作相关包移出实验组后，旧目录里的原生构建产物可能导致 make clean 中止。"
---

# `make clean` 中止时如何清理旧版 CUA 构建产物

[English](guide.md) | 中文

## 变更

[自动电脑操作转为内置插件](../../v0.3.0-rc.1/cua-bundle-retired/guide.zh.md)后，相关包从 `packages/experimental/` 移到了 `packages/computer-use/`。如果你从源码构建过实验版，旧目录里可能还留有原生构建产物。旧目录已没有 `package.json`，`make clean` 会报 `unknown entries remain`，在删除任何文件前停止。新克隆的仓库无需清理。

## 迁移

1. 将报错中的路径与下表核对。只处理 `packages/experimental/` 下已没有 `package.json` 的旧包目录，保留 `packages/computer-use/` 下的文件。
2. 逐项检查，只删除确认是构建产物的文件和目录。如果发现源码、本地改动或符号链接，先停下来单独检查。
3. 如果还留有空的 `native/` 目录，在它的父目录中运行 `rmdir native`。即使 `native/` 为空，也会导致清理中止。
4. 回到仓库根目录运行 `make clean` 或 `pnpm run clean`，确认命令成功，旧包目录已删除。

| `packages/experimental/` 下的旧包 | 构建产物相对于旧包目录的路径 |
|---|---|
| `app-cast` | `native/bin/` |
| `cua-animations` | `native/.build/`、`native/bin/` |
| `cua-macos` | `native/.build/`、`native/bin/`、`cua-helper.json` |
| `cua-windows` | `native/.build/`、`native/bin/` |
