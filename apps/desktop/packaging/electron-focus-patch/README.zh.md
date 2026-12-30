---
description: "Desktop 打包准备运行时时应用的原生 Electron 补丁，使嵌入式浏览器 guest 获得页面焦点而不转移窗口焦点。"
---

# Electron 焦点补丁

[English](README.md) | 中文

## 概要

Desktop 打包时会修补固定版本的 Electron 二进制，使针对嵌入 `<webview>` guest 的 CDP 输入、焦点模拟和 `Page.bringToFront` 把页面焦点交给该 guest，而不把原生窗口焦点转给 Desktop 窗口。补丁只在构建期、签名之前运行一次；已安装的应用从不修改自身文件。

## 目录

- [构建行为](#build-behavior)
- [开发启动](#development-launches)
- [支持的目标](#supported-targets)
- [修改 stub](#changing-the-stubs)

<a id="build-behavior"></a>

## 构建行为

在 macOS、Windows x64 和 Linux x64 上，[运行时准备脚本](../../scripts/prepare-runtime.ts)解压 Electron 后调用[补丁程序](patch.ts)。固定版本的摘要或任一钩子位置的原始指令不匹配时，打包中止。补丁程序写入已提交的 [stub 字节](stubs.generated.ts)，并把各钩子重定向到这些 stub。macOS 在检查 Node 版本前对打过补丁的应用包做临时签名（ad hoc）。随后 electron-builder 复制分发包、应用 fuse 并为最终应用签名。

Linux x64 使用 ELF 可执行加载段中的 `INT3` 对齐填充区。补丁按虚拟地址计算相对跳转距离，写入文件时减去该段虚拟地址与文件偏移的差值。ELF 文件头、段权限和文件大小保持不变。

在 Windows x64 上，补丁扩展 `.text`，并按地址顺序将对应的运行时函数记录插入 `.pdata`。各节的相对虚拟地址保持不变。`.rsrc` 之后只有 `.reloc`，因此 electron-builder 可以在签名前写入 ASAR 完整性信息、图标和版本信息。

| 原生操作 | 对嵌入 guest 的影响 |
| --- | --- |
| CDP 输入焦点 | 在目标 guest 的主 widget 上设置页面焦点。 |
| CDP 按键、文本插入和输入法预编辑 | 发往主 widget 的输入跟随 guest 内部的焦点。显式指定子 widget 时，输入仍由该子 widget 接收。 |
| 鼠标事件预派发 | 对带 `kFromDebugger` 标记的 guest 事件跳过 WebContents 焦点转移。 |
| 焦点模拟清理 | 即使焦点模拟已处于关闭状态，再次关闭模拟或断开调试器也会恢复页面焦点状态。只有 guest 的主帧树持有焦点且顶层视图拥有原生焦点时，guest 才保留焦点。已有的捕获状态会被释放。 |
| CDP `Page.bringToFront` | 保留激活通知，再聚焦 guest 自己的主 widget，而非最外层 WebContents。顶层目标仍走原生窗口聚焦。 |

<a id="development-launches"></a>

## 开发启动

`dev:desktop` 和 `start:desktop` 按已安装的 Electron 可执行文件报告的架构选择焦点补丁。macOS 会为[开发应用包](../../scripts/development-app.ts)打补丁并做临时签名（ad hoc）。缓存记录包含 Electron 的架构，存放在应用包外。准备脚本在替换应用包前删除缓存记录，签名成功后才重新写入。签名失败时，下次启动会重新构建应用包。

其他受支持的平台在 `.desktop-build/development` 下[暂存打过补丁的副本](../../scripts/development-electron.ts)。已安装的 `electron` 包保持不变。对于不支持的目标，启动脚本会打印警告并保留 Electron 默认的焦点行为。

<a id="supported-targets"></a>

## 支持的目标

补丁支持 macOS arm64、macOS x64（Intel）、Windows x64 和 Linux x64 上的 Electron 44.11.5。Windows ARM64 和 Linux ARM64 保留 Electron 默认的焦点行为。直接对不支持的目标调用补丁程序会抛出 `UnsupportedFocusPatchTarget`。每次升级 Electron 都需要更新所有支持目标的摘要、偏移和 stub。

<a id="changing-the-stubs"></a>

## 修改 stub

修改汇编源码后，用[生成器](generate.ts)重新生成常量，并替换对应的[夹具对象](../../tests/fixtures/electron-focus-patch)。Clang 将 macOS 和 Linux 的 stub 汇编成 Mach-O 对象。Linux x64 和 macOS x64 共用 [System V 汇编代码](focus-stubs-sysv-x64.inc)，分别指定目标地址和查询原生焦点的方法。Linux 可执行文件只写入指令。Windows 使用 `ML64` 指定的 `ml64.exe`。通过 `--mac-arm64-object`、`--mac-x64-object`、`--linux-x64-object` 或 `--win-x64-object` 传入在其他平台汇编的对象。

[补丁测试](../../tests/electron-focus-patch.spec.ts)将夹具对象与已提交的指令比对，并在 `/usr/bin/clang` 可用时重新汇编 macOS 和 Linux 的源码。把 `DSH_FOCUS_PATCH_MAC_ARM64`、`DSH_FOCUS_PATCH_MAC_X64`、`DSH_FOCUS_PATCH_LINUX_X64` 或 `DSH_FOCUS_PATCH_WIN_X64` 设为原始二进制文件路径，可校验补丁后整个文件的摘要。

将补丁后的 Electron 可执行文件路径传给[原生焦点测试](../../tests/fixtures/iab-focus/run-native-smoke.py)，可验证 guest 输入、窗口激活行为和调试器断开后的焦点。测试会检查目标 guest 的预编辑文本和选区、另一个 guest 与宿主编辑框的输入隔离、发往跨进程 iframe 的输入法预编辑，以及原生点击后切换窗口时的焦点。

在 Linux 上，测试脚本检测到 Wayland 或收到 `--wayland` 参数时，会启动独立的无界面 Mutter 会话。此模式需要安装 `mutter`、`dbus-run-session` 和 Python 的 `dbus` 模块。测试先检查激活 guest 时前台窗口是否保持不变，再单独检查顶层窗口的 `Page.bringToFront` 行为，并在独立显示环境中用 Alt+Esc 切换窗口。其他模式需要交互式桌面。

## Dev Note

None.
