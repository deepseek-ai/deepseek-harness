# Agent Note：应用预览作为 Computer use helper 应用的伴随进程采集

Status: implemented

[English](2026-12-03-app-cast-computer-use-companion.md) | 中文

## 问题

[应用投屏](../../../../packages/experimental/app-cast/README.zh.md)用自己的原生 helper 采集每个预览。macOS 把屏幕采集归属于采集进程的 responsible process：由 DSH Desktop 启动的 helper 在 Desktop 的授权下采集，源码检出时则在终端的授权下采集。Desktop 从不申请屏幕录制，本地打包的构建为 ad-hoc 签名、每次重打包都会丢失授权，而使用 Computer use 的人已经为截图把屏幕录制授权给了 `DSH Computer Use.app`。预览本会在一个留不住授权的应用上，向同一个人再要一次同样的权限。

## 决定

Computer use helper 应用把采集 helper 作为伴随进程启动。控制协议增加一个私有请求 `spawnCompanion`：helper 连接宿主监听的 Unix socket，并把宿主提供的可执行文件作为自己的子进程启动，该连接作为子进程的标准输入输出。子进程的 responsible process 是 helper 应用，因此 Computer use 持有的授权覆盖采集，helper 应用的权限页仍是该授权状态、申请和设置跳转的唯一所有者。

- **采集代码留在 app-cast。** helper 和之前一样随 Desktop 构建、打包和签名，两个平台都是；无论由 Desktop 还是 Computer use helper 启动，它说同一套 JSON-lines 协议。不同的只是谁启动它：`@deepseek-ai/dsh-cua` 声明可选服务 `cuaCompanionLauncher`，`@deepseek-ai/dsh-cua-macos` 提供它，没有 provider 提供时 app-cast 直接启动 helper，即 Windows。
- **Computer use 不依赖 app-cast。** `spawnCompanion` 对采集一无所知；关闭应用投屏行后它永远不会被发送。
- **独立进程，而非控制进程。** 采集故障不会带走负责释放按住的输入和提供同意的进程。
- **helper 只接受自己团队的代码。** 正式版 helper 只运行同一团队签名的可执行文件；源码构建的 ad-hoc 签名 helper 没有团队，运行任何有效签名的可执行文件。该 socket 和控制 socket 一样对同用户的任何进程可达，所以这条规则说明 helper 会运行什么，而不是防御该用户。
- **持有超出请求本身。** 启动伴随进程的控制连接保持打开直到伴随进程的连接关闭，使 helper 应用在子进程仍在采集时持续运行并对其负责，而不是随最后一个客户端退出。

## 考虑过的替代方案

**把采集引擎作为第二个连接角色搬进 helper 应用。** 同样只需一次授权，但 Computer use 的原生包要承担 ScreenCaptureKit 流、Metal、帧转发生产端 SDK 及其许可证、第二套协议和 socket，并且每次采集改动都要重新发布 helper；`cuaWindowStreams` 为一个消费者给 CUA 服务面加入了采集语义。

**把采集引擎作为动态库加载进 helper 进程。** helper 应用以 hardened runtime 运行，加载另一个身份签名的库需要在持有辅助功能授权的进程里关闭库校验，而且采集故障会带走控制进程。

**保留 Desktop helper 并由它申请授权。** 只修复首次运行：授权仍落在 Desktop 或启动它的终端上，仍随每次 ad-hoc 重打包消失，仍向同一个人要两次。

## 后果

一次授权覆盖截图和预览。helper 应用的代次摘要、发布和公证不受采集改动影响；采集 helper 随 Desktop 变化。macOS 尚未给出的授权由伴随进程报告为 `permission-denied`，预览显示它并提供 Computer use 权限页入口。

伴随进程只在 helper 应用运行期间继承其归属。持有让它在伴随进程连接期间保持运行；在运行中的伴随进程之下被替换的 helper 不影响已经开始的采集，下一次预览在新实例下启动。

真正重要的验证在真机上：由签名的 helper 应用启动的伴随进程在其授权下采集、Desktop 无需授权，且团队签名规则接受打包后的 helper。这些运行记录属于 pull request 的测试记录，而非本说明。
