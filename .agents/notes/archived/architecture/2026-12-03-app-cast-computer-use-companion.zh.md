# Agent Note：应用预览作为 Computer use helper 应用的伴随进程采集

Status: implemented
Archived: 2026-12-13

[English](2026-12-03-app-cast-computer-use-companion.md) | 中文

## 问题

[应用投屏](../../../../packages/computer-use/app-cast/README.zh.md)用自己的原生 helper 采集每个预览。macOS 把屏幕采集归属于采集进程的 responsible process：由 DSH Desktop 启动的 helper 在 Desktop 的授权下采集，源码检出时则在终端的授权下采集。Desktop 从不申请屏幕录制，本地打包的构建为 ad-hoc 签名、每次重打包都会丢失授权，而使用 Computer use 的人已经为截图把屏幕录制授权给了 `DSH Computer Use.app`。预览本会在一个留不住授权的应用上，向同一个人再要一次同样的权限。

## 决定

私有请求 `startCompanion` 接受种类 `app-cast` 和已监听的 Unix socket。Computer use helper 应用连接 socket，以该连接作为标准输入输出启动内置的采集伴随进程，然后确认就绪。macOS 把采集归属于 helper 应用，屏幕录制授权由它的权限页管理。

- **采集归 app-cast 所有。** 两个平台使用 app-cast 的可执行文件和 JSON-lines 协议。Windows 直接启动它。macOS 上 app-cast 使用由 `@deepseek-ai/dsh-cua` 声明、`@deepseek-ai/dsh-cua-macos` 提供的可选服务 `cuaCompanionLauncher`。
- **独立进程，而非控制进程。** 采集故障不会带走负责释放按住的输入和提供同意的进程。
- **应用选择可执行文件。** 正式版和开发版的签名应用包都在固定位置内置伴随进程。helper 校验其签名，有团队标识时还要求签名团队一致。
- **控制连接持有子进程。** 伴随进程传输期间宿主保持控制连接。关闭控制连接会停止并回收子进程。

## 考虑过的替代方案

**把采集引擎作为第二个连接角色搬进 helper 应用。** 同样只需一次授权，但 Computer use 的原生包要承担 ScreenCaptureKit 流、Metal、帧转发生产端 SDK 及其许可证、第二套协议和 socket，并且每次采集改动都要重新发布 helper；`cuaWindowStreams` 为一个消费者给 CUA 服务面加入了采集语义。

**把采集引擎作为动态库加载进 helper 进程。** helper 应用以 hardened runtime 运行，加载另一个身份签名的库需要在持有辅助功能授权的进程里关闭库校验，而且采集故障会带走控制进程。

**保留 Desktop helper 并由它申请授权。** 只修复首次运行：授权仍落在 Desktop 或启动它的终端上，仍随每次 ad-hoc 重打包消失，仍向同一个人要两次。

## 后果

一次授权覆盖截图和预览。macOS 应用包的代次摘要和公证发布产物都包含 app-cast 可执行文件。macOS 尚未给出的授权由伴随进程报告为 `permission-denied`，预览显示它并提供 Computer use 权限页入口。

伴随进程只在 helper 应用运行期间继承其归属。持有让它在伴随进程连接期间保持运行；在运行中的伴随进程之下被替换的 helper 不影响已经开始的采集，下一次预览在新实例下启动。

真正重要的验证在真机上：由签名的 helper 应用启动的伴随进程在其授权下采集、Desktop 无需授权，且团队签名规则接受打包后的 helper。这些运行记录属于 pull request 的测试记录，而非本说明。
