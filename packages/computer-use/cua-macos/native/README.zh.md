---
description: "macOS 原生辅助程序的请求协议、输入语义、共享服务和验证命令。"
kind: "package-reference"
---

# dsh-cua 原生辅助程序

[English](README.md) | 中文

## 摘要

该 JSON-lines 辅助程序支持 macOS 14 及以上，使用 Swift 6、AppKit、辅助功能、CoreGraphics 和 ScreenCaptureKit。程序改写了 MIT 许可的 Cua Driver 部分行为，不加载外部驱动。`upstream.json` 记录固定的上游版本、改写的 Swift 文件和本地模块；`LICENSE.cua-driver` 保留 MIT 声明。

## 目录

- [构建与服务](#build-and-service)
- [请求协议](#request-protocol)
- [观察与输入](#observation-and-input)
- [验证](#verification)

-----

<a id="build-and-service"></a>
## 构建与服务

运行 `pnpm --dir packages/computer-use/cua-macos run build:native`，在 `native/bin/darwin-<arch>` 下生成带签名的 `DSH Computer Use.app`，`current.json` 选择完整的内容摘要目录。默认使用临时签名；正式打包可传入 `--identity` 指定 Developer ID，并由发布流程完成公证。Host 运行应用内的 `--ensure-shared` 入口，经 LaunchServices 后台启动服务。最后一条连接完成清理后，服务退出。 helper 嵌套在另一个 `.app` 内时，启动器先把完整的已签名应用复制到 `~/Library/Application Support/DeepSeek Harness/Computer Use/<runtime-key>/`，再启动它。每个不可变目录都校验可执行文件哈希和应用签名，旧目录保留给仍在运行的安装版本使用，使两项 macOS 权限都归属于 helper。校验失败会中止启动；删除报错中指定的缓存目录后再重试。

要为源码仓库选择辅助程序，请在仓库根目录运行 `pnpm run build:native-cua`。该命令将选择记录写入 `native/.build/prepared/<arch>/selection.json`，与 `native/bin` 分开。开发构建使用 `com.deepseek.harness.computer-use.dev`，默认使用临时签名。`official` 构建使用 `com.deepseek.harness.computer-use`，需要 Developer ID 签名。参见[构建时签名设置](../README.zh.md#use-this-package)。

底层构建 CLI 使用 `--identity <证书名称或 SHA-1 指纹>` 和 `--keychain <绝对路径>`；正式打包可省略 `--keychain`，使用用户搜索列表。构建不生成、解锁或移除签名身份；所选证书不可用时签名失败。

[开发者签名 skill](../../../../.agents/skills/dsh-cua-macos-signing/SKILL.md)可以在 `~/.cua-macos-keys/` 生成独立身份，为开发构建选择该身份，并按需解锁或移除。私钥和密码由开发者单独维护，删除 DSH home 不会删除它们。同一用户的进程可以读取保存的密码并使用该身份签名。

临时签名依赖代码哈希，二进制变化后可能需要重新授权。使用相同证书的开发构建共用包含 Bundle ID 和证书的指定要求。首次授权仍需在系统设置中完成；签名要求相同不代替授权后重建、跨 worktree 的实际权限验证。

证书签名包含签名时间。开发构建在 `sources/` 中记录每个未签名应用与证书指纹对应的目录，内容不变时复用该目录。临时签名使用独立记录。显式传入证书名称时会重新签名，因为续期可能改变名称对应的证书。

`native/.build/prepared/<arch>` 和 `native/bin/darwin-<arch>` 中的各代应用不会自动清理。正式打包时使用全新的 `--output-directory`，或确认没有客户端使用后清理打包输出再构建，避免旧应用进入 tarball。安全签名时间戳可能让相同源码生成不同代应用。

手动工作流 **Package CUA helper · macOS · arm64 + x64** 的[配置](../../../../.github/workflows/cua-helper-package-macos.yml)在 `dsh-mac-package-trial` 构建两种架构。手动启动时，在 **Use workflow from** 中选择可信的分支或 tag，再选择机器 `preset`。checkout 使用本次 Actions 运行记录的提交；由发布工作流调用时使用调用方本次运行的提交。手动运行始终构建新产物。发布复用使用 Node 原生 `fetch` 和工作流提供的 `GH_TOKEN` 查询 GitHub API。签名凭据沿用[macOS 打包配置](../../../../apps/desktop/packaging/README.zh.md#macos-actions)。打包无需 macOS 桌面登录或 Rosetta。在仓库根目录运行 `node --import tsx/esm scripts/cua-helper/package.ts --out <new-directory>` 可执行相同准备。完整应用签名、公证和贴票后才确定最终内容摘要，再从解包后的 `cua-helper.tgz` 验证架构、签名、票据、Gatekeeper 和文件完整性。打包不启动 helper。

在已登录的 macOS 桌面会话中运行 `python3 scripts/cua-helper/smoke.py <helper-executable>`，检查随包分发的 helper。脚本从 `getCapabilities` 检查权限和锁屏状态，从 `permissionStatus` 核对平台和应用名称，并在断开连接后等待 helper 退出。未授权或锁屏状态未知都可以通过检查。脚本不申请权限，也不查看其他应用。在 Apple Silicon 上运行 x64 版 helper 需要 Rosetta。命令失败、超时或启动回复无法解析时，会输出捕获的 stdout 和 stderr；无效编码只在诊断文本中替换，协议解析仍严格校验。打包成功不代表运行验收通过。helper 打包保留独立的[诊断记录](../../../../apps/desktop/packaging/README.zh.md#macos-release-signing)，包括桌面安装包开始构建前发生的失败。

工作流保留 `cua-helper.tgz` 和 `cua-helper.json`。清单记录原始构建的产品版本、commit、Team ID、两份应用摘要、源码摘要和构建摘要。[Release publish](../../../../.github/workflows/release-publish.yml)始终调用该工作流，再按返回的 run ID 和 artifact ID 下载所选产物，生成 provider 的 npm 包。准备步骤校验当前 helper 的源码摘要、选定的构建摘要、两种架构、应用目录、文件字节和执行权限。npm 发布在写入注册表前重新检查实际 provider tarball。无关 commit 或产品版本变化时，复用保留原始清单和已签名字节。普通 PR 发布检查不使用签名凭据。

**Release publish (dsh)** 接受可选的 `cua_macos_run_id`：填写构建运行页面 URL 中 `/actions/runs/` 后的数字，不填 job ID。发布工作流开启 `reuse`，并通过 helper 的 `workflow_call` 参数传入这个选择；这两个复用参数均不出现在 helper 的手动表单中。`cua_macos_run_id` 留空时自动查找，查询这两个工作流最近 14 天创建且已结束的运行，选择未过期的匹配产物。只有旧格式产物 `cua-helper-<run>-<attempt>-<key>` 的运行无法复用。发起新版本发布时，将该字段留空即可查找匹配的 `cua-helper-macos-<run>-<attempt>-<key>` 产物，找不到时会重新构建。选择在 Mac 上执行，早于 pnpm 准备和依赖安装。命中时跳过安装、编译、签名和公证，自动查找未命中时重新构建。手动指定 run ID 时先固定最新 attempt，再选取该 run 历史中最后一次实际执行的 helper job。仅重跑 pack/publish 时仍可使用原 helper 产物；若更新的 helper 执行失败，则不复用更早的成功产物。产物缺失或过期、输入不匹配时直接失败，不改选其他运行。后续 npm 失败不影响成功的 helper job。GitHub API 读取失败会停止选择。运行摘要链接实际构建者；只复用产物的运行不重新上传副本，手动选择时填写摘要所链接的构建 run ID。产物保留 14 天。选择后过期或被删除会使下载失败，不自动改选或构建不同字节；按下方重试说明处理。

[源码摘要](../../../../scripts/cua-helper/build-inputs.ts)覆盖 CUA 原生源码和资源、app-cast 采集源码、构建脚本与包清单、CUA/Desktop 打包脚本、两份工作流、包与编译器配置、锁定依赖、pnpm 配置和补丁；受跟踪的 `node_modules` 文件也参与比较。包清单只排除版本字段，其余字段保留。构建摘要还包含 preset、Node/Swift/Clang/Python 版本、macOS SDK build、签名身份、Team ID 和证书容器摘要，不包含密码。选择时使用生产运行的 GitHub `head_sha`，独立比较对应 Git 树与包清单 blob 和当前 checkout 的路径、字节及执行权限，不能仅凭产物自报摘要认定源码一致。helper 依赖安装禁用生命周期脚本和 pnpmfile hooks。输入缺失或 GitHub 证据无法读取时失败。没有匹配记录的旧产物需要重新构建。选择仍需等待 Mac runner 并检出代码，消费产物的 pack job 再校验下载的应用字节。

npm 发布在上传部分包后失败时，只重跑 **Publish to npm**，复用保留期内的 `dsh-npm-tarballs`（7 天）。该 job 上传原 tarball，跳过已发布且字节相同的包。此次重试不要重跑全部 job。若必须新建运行，以同一 commit 和版本重新打包，请填写打包摘要中的两个原始构建编号 `cua_macos_run_id` 和 `cua_windows_run_id`。重新签名会改变 Windows helper 的时间戳和包的哈希值。原产物不可用或任何重新打包的内容不同时，应停止发布；不能用不同内容替换已有 npm 版本。

启动错误通过当前用户专用、每次启动独立的错误文件和 launcher 的 JSON 错误帧保留错误码与消息。等待启动锁和就绪状态共用一个期限，系统启动应用的耗时计入该预算。就绪记录必须指向本次启动的 PID。新实例启动失败后，launcher 强制终止并等待其退出，再报告失败；清理另有与启动超时等长的期限。连接已有服务失败时不会终止该服务。

应用图标通过 `pnpm --dir packages/computer-use/cua-macos run build:icon` 从 [Computer Use 图形](../../cua/icon.svg)生成。原生图标在图形下添加不透明的白色圆角底板，外侧四角保持透明。系统授权提示和 DSH 权限页使用这个应用图标。

共享服务在 `/tmp/dsh-cua-<uid>` 下使用仅所有者可访问的 Unix socket，以可执行文件的 SHA-256 区分实例。版本锁选出一个进程，另一个真实可执行路径锁排除同一路径的不同构建。首帧为协议版本 1 的 `hello`，包含运行时标识以及该连接的字节、AX、操作、截图、事件间隔和清理限制。`ready` 返回已核实的运行时标识、PID 和实例 ID。每条连接拥有独立的 AXWorker。stdin/stdout 入口是该服务的诊断代理。

AppKit 在主事件循环上运行。阻塞式 socket 接收与握手使用后台队列，服务回调明确声明 `@MainActor @Sendable` 隔离，并弱引用服务对象。关闭时会释放已接收的连接，包括尚未完成握手的连接。阻塞式 AX 和输入使用每条连接的串行 actor，所有连接共享用于完整桌面操作的 FIFO。socket 写出不占用操作槽位。请求取消会等待原生工作停止，不取消连接的生命期控制器。截图超时只结束该请求。未完成的系统捕获保留唯一捕获槽位，直至真实回调到达；期间新截图返回 CAPTURE_BUSY，AX 和输入仍可用。只有无法停止的操作或清理才可能使共享进程失效。代理接受 `--max-request-bytes`、`--max-response-bytes`、`--ax-timeout-ms`、`--timeout-ms`、`--screenshot-timeout-ms`、`--shutdown-grace-ms` 和 `--text-event-interval-ms`；Host 在 hello 中设置相同限制。AX 超时约束单次系统调用。取消可能发生在部分输入之后，结果不确定的输入不自动重放。


-----

<a id="request-protocol"></a>
## 请求协议

每条连接通过握手字段 `recentActivityWindowMs` 或参数 `--recent-activity-window-ms` 设置窗口监视时长，默认 30000 毫秒，填 `"off"` 可关闭本连接的监视。其他连接仍可检测这条连接派发的操作。输入文本时，helper 订阅接收进程的焦点窗口变化。同一窗口连续收键时沿用同一个到期任务，监视时长从最近一次派发算起。应用不支持焦点通知时，只在首尾两次派发分别核对窗口。保持键的焦点查询在共享输入锁外执行。外部按键事件带有窗口编号时直接使用该编号。helper 核对窗口归属，不保留键码或文本。令牌按进程实例、窗口 ID 和连接区分。命中时 helper 消耗令牌，为持有令牌的连接保存一条提醒。Host 在请求模型前通过 `takeWindowActivity` 取走待投递提醒。连接关闭时清除剩余提醒。

握手字段 `hello.config.simulateUserInput` 为可选布尔值，默认 `false`。关闭时 Host 省略该字段，以兼容旧版 helper。开启时需要支持该字段的 helper。该连接的操作会被其他监视目标窗口的连接识别为外部输入（`external-input`）。即使关闭窗口监视，这些操作也会重置其他连接的空闲时间。对于 `all` 和 `keyboard`，helper 分别保留最近一次输入的连接和时间，以及其他连接中最近一次输入的时间。检查时只排除当前连接自身的输入。断开连接不会缩短等待时间。

窗口活动与输入准入分别处理。helper 通过 Quartz 查询键盘或整机输入距今的时间。握手中的 `inputGap.show`、`inputGap.activate` 和 `inputGap.useSystemInput` 分别指定 `quietForMs`、`maxWaitMs` 和 `events`（`keyboard` 或 `all`）。桌面队列等待超过该动作的准入期限时，在派发前返回 `DESKTOP_QUEUE_TIMEOUT`。复查延迟且无法确认截止时已满足空闲间隔时，派发前返回 `INPUT_GAP_TIMEOUT`。

操作帧为 `{ "id": "opaque request id", "method": "method name", "params": {} }`。对应回复只包含 `result` 或 `error: {code, message}` 中的一项；无效信封返回 `INVALID_REQUEST`，ID 为 null。每条连接同时最多发送一个操作。`{ "type": "cancel", "id": "request id" }` 取消该请求，迟到的取消不会产生额外回复。`protocol.schema.json` 定义操作字段。

请求信封在 `id`、`method`、`params` 之外带 `"prepare": true` 时，表示它要自己的 `prepare` 帧；信封不接受其他字段，不带该字段的请求收不到这一帧。所有操作走同样的步骤：先做完所有能在执行前拒绝它的检查，再发送 `{ "type": "prepare", "requestId": "request id", "wait": false }`，然后执行。被拒绝的请求不发帧。`mouseMove`、`click`、`drag`、`scroll`、`setValue`、`performAction` 和 `invoke` 作用于请求指定的窗口时，帧里还带 `"pointer": { "x": 0, "y": 0, "gesture": {} }`，其中 `gesture` 是 `{ "kind": "move" }`、`{ "kind": "click", "count": 1, "holdMs": 0 }` 或 `{ "kind": "drag", "toX": 0, "toY": 0, "durationMs": 0 }`，坐标为窗口内的点。按元素的操作发送元素的中心点，中心点在窗口之外时不带指针输入。`"wait": true` 的帧一定带指针输入：客户端回复 `{ "type": "dispatch", "id": "request id" }` 后 helper 继续，否则等到请求截止前一秒，再减去点击或拖拽自身所需的时间；找不到等待中请求的 `dispatch` 会被忽略。等待之后，窗口已移动或改变大小的请求以 `WINDOW_CHANGED` 失败。剩余时间不足的请求，以及所有不带指针输入的操作，发送 `"wait": false` 并立即执行。按键和鼠标按键的释放也发这一帧，并且不会因它被拒绝或推迟。读操作在读取之前发帧，因此发帧之后仍可能失败。`show` 在发帧之前选定要显示的窗口；应用处于隐藏状态时，要先取消隐藏才能选定窗口，这一步的失败发生在发帧之后。`paste` 在发帧之前找到应用的粘贴命令，发帧之后才写入剪贴板。stdio 客户端把 `prepare` 帧转发到标准输出，不能回复它。

仅供 Host 使用的私有请求 `startCompanion {kind: "app-cast", socket}` 连接绝对的 Unix socket，校验应用包内 `Contents/Helpers/dsh-app-cast-helper` 的签名（helper 应用带团队签名时要求同一 Team ID）并拒绝符号链接，然后以 `--companion` 启动该可执行文件，把 socket 作为标准输入输出，并在 fd 3 上传入就绪管道。子进程向 socket 写入采集协议握手并把一个就绪字节写入 fd 3 后，请求返回 `{ready: true}`。每条连接至多持有一个伴随进程，关闭连接会停止并回收它。未知种类和无效参数返回 `INVALID_ARGUMENT`；未签名或团队不符的可执行文件返回 `COMPANION_REJECTED`；socket、启动和提前退出失败返回 `COMPANION_START`。

截图诊断通过原始连接发送 `type: "diagnostic"` 帧。记录包含 requestId、stage、从接收开始计算的 elapsedMs 和可选的 errorCode，不含窗口标题、AX 文本或图片字节。stdin/stdout 代理在 stderr 上以 `[cua-screenshot]` 前缀转发诊断，操作回复仍写入 stdout。Host 保留有上限的诊断缓冲区，并将其附在截图失败中。

成功的 `activate` 返回 `dispatched` 和 `foregroundChanged`。只有 helper 实际发出激活请求时 `dispatched` 才为 true，应用已在前台时为 false。发出请求后，helper 从 WindowServer 采样前台进程、其最前窗口和各显示器的当前桌面。目标应用在前台且采样保持一个系统动画时长不变（发生桌面切换后为两个动画时长）时返回，最迟在四个动画时长后或请求截止前一个动画时长返回。提前截止时采用最后一次采样，因此窗口输入前须重新读取窗口状态。观察到前台进程或窗口变化时，后者为 true，两者均确认相同时为 false，证据不足时为 null。原生结果还包含 `foreground`，记录请求 ID、目标 PID、是否请求激活以及操作前后的进程和窗口。这些采样可能与其他桌面操作交错。

| 方法 | 结果 |
| --- | --- |
| `getCapabilities` | `{permissions: {accessibility, screenRecording}, sessionLocked}`。权限值是布尔型预检结果，不打开系统提示。TypeScript provider 在暴露结果前合并其静态启动字段（`platform`、`methods`、`appLevelAccessibility`、`keyboard`、`browser`、`coordinateSpace`）。 |
| `listApps` | 运行中的普通应用数组，元素为 `{pid, name, bundleId?, identity, isRunning: true}`。`identity` 是规范化的 `.app` 路径，无法取得应用包路径时为 null。 |
| `findApps` | 从标准应用目录或绝对应用路径返回安装匹配项 `{id, displayName, identity, isRunning, pid?}`，其中 `identity` 用于区分安装副本。空字符串或 null 列出全部扫描到的安装副本，不受匹配数量限制。发现过程不启动应用。 |
| `getApp` | 运行中的选择返回 `{appHandle, pid, name, bundleId?, running: true, authorization}`。未运行的选择返回 `{appHandle, name, bundleId?, running: false, authorization}`，其中没有 `pid`，并等待 Host 授权。找到安装包后，按可执行文件路径查找运行进程。若匹配多个进程，返回 `AMBIGUOUS_APP`，可从 `listApps` 选择 PID。 |
| `launchApp` | Host 授权后，打开待启动的安装副本并将句柄绑定到已核实的进程，全程不请求激活；有歧义的待启动选择以 `AMBIGUOUS_APP` 失效。对已选定的运行应用，请求新实例并返回 `{dispatched: true}`，原句柄继续绑定原先选定的进程。 |
| `listWindows` | WindowServer 返回所属窗口的 `{windowId, appName, title, bounds, isOnScreen, onCurrentSpace, cacheOnly?}`，Space 归属可能为 null。只有离屏、面积为零或已确定位于其他 Space 的辅助窗口带有 `cacheOnly: true`。Host 用这些记录更新尺寸，枚举时省略它们。窗口级观察仍可返回显式选中的目标，工具结果不含这个私有字段。 |
| `getState` | `{appHandle, windowId, focusedWindowId, snapshotId, tree, elements, windows, truncated, hasUnreadableElements?}`。应用级观察的 `windowId` 为 null。元素包含不透明字符串 `elementId`、role、title、value、description、identifier、bounds、actions 和 enabled 状态。元素边界为 null 或屏幕 point 单位的 [x, y, width, height]，窗口输入使用局部 point。这些结构化元素诊断供原生检查保留，模型工具投影会移除它们。不可用的可选描述属性为 null，无法取得的动作列表为空；权限、通信和无法确定观察范围的错误仍会拒绝观察。 |
| `listActions` | 先列出控件的完整原生动作名，再列出可写属性的 `Role.Attribute.Set`。`Role.Attribute.Set` 是属性写入的专用名称，角色和属性名必须非空且不含点号。只考虑控件报告为可写的属性。需要元素引用的属性，以及实际值类型无法编码的动态属性，都会省略。非连续文本选区可以使用系统定义的范围数组写入。 |
| `getActionSchema` | 按完整动作名查询参数的 JSON Schema。原生动作无须参数。动作枚举、参数查询和写入共用属性定义。schema 说明参数类型、单位和必填字段。设置控件方向或排序方向时，传入的字符串必须与列出的取值大小写一致。文本控件接受字符串，滑块和步进控件可接受数字或字符串。未知属性按实际值类型处理，只凭动作名无法确定具体控件的取值范围。 |
| `show` | 未指定 `windowId` 时，优先返回已显示的普通窗口，其次恢复最小化的窗口，否则向选中的运行中应用发送一次重新打开请求。返回实际在屏的窗口 ID。指定 ID 时只显示原窗口，原窗口已关闭时返回错误并提示使用 `app.show()`。`dispatched: false` 表示窗口已经显示。 台前调度开启时，根据窗口 ID 定位系统提供的侧栏窗口组，调用其 `AXAddToStage` 动作，归还焦点后确认目标在原组以正常尺寸显示。如果侧栏组包含多个窗口，只有在这些窗口都属于目标应用时，才可由应用级 show 移入顶层窗口。 排队和窗口恢复共用请求开始时按 `timeoutMs` 确定的截止时间。应用处于隐藏状态时先取消隐藏，其窗口在各自桌面重新显示，应用不会被激活。应用级 show 优先选择当前桌面的窗口，其次选择其他桌面上已显示、已最小化或位于侧栏的窗口。对其他桌面的窗口，WindowServer 的显示顺序确认窗口已显示，辅助功能确认窗口已最小化。未进入显示顺序且辅助功能未暴露的窗口视为已关闭，按 ID 显示时返回 `WINDOW_UNAVAILABLE`；其余无法确认的状态返回 `BACKGROUND_RESTORE_UNAVAILABLE`。最小化的窗口在其所在桌面还原。应用在前台时，helper 在还原期间暂时持有前台，先把原焦点窗口提到最前，再把前台归还给它；该窗口必须位于当前桌面。持有前台依赖 macOS 14 已弃用的 `activateIgnoringOtherApps` 选项；系统拒绝时请求失败，窗口保持不变。请求失败或取消时，helper 仍会在两个动画时长内归还前台。台前调度开启时，只有 WindowServer 与辅助功能报告的窗口尺寸一致，才算已显示；辅助功能常常不暴露其他桌面的窗口，这类窗口按侧栏窗口处理。对其他桌面的侧栏窗口，helper 通过 SkyLight 把该窗口设为键盘焦点窗口并提到最前，程序坞随之把其显示器切到窗口所在桌面，台前调度展开窗口；随后 helper 用同样方式把原焦点窗口提回最前，失败或取消时也会这样做。原焦点窗口所在的显示器切回原桌面，其他显示器停留在窗口所在桌面。屏幕上没有焦点窗口时请求在任何改动前失败；期间其他应用取得前台时保留其前台，请求返回失败。 |
| `invoke`, `performAction`, `mouseMove`, `toggleMouse`, `click`, `setValue`, `selectText`, `typeText`, `paste`, `pressKey`, `sendKeyEvent`, `scroll`, `drag` | `{dispatched: boolean}` 记录原生分派；`invoke` 在没有可用的默认动作时返回 false。`mouseMove` 还报告 `hoverRoute` 和 `systemPointerMoved`。需要读取新状态以核实预期的应用变化。 |
| `screenshot` | `{mimeType: "image/png", data, pixelWidth, pixelHeight, bounds, coordinateSpace: "window-points", windowId}`。Retina 显示器上 PNG 像素尺寸可能不同于窗口 point 尺寸。 |

每个面向应用的操作都要求使用同一 helper 的 `getApp` 返回的 `appHandle`。helper 固定 PID 和内核进程启动时间，进程退出或 PID 被复用后使句柄及其全部快照失效。再次调用 `getApp` 可取得替代进程，不会重新激活旧句柄。随机的 helper 命名空间防止已终止 helper 的句柄与替代实例重合。只有进程仍存活且授权身份相同时才复用句柄；授权身份变化会使旧句柄失效并创建新句柄。完成待启动选择时，如果授权后当前连接已经持有同一进程、同一授权身份的句柄，`launchApp` 返回 `STALE_APP`，只有待启动句柄失效。启动后检查失败会使待启动句柄失效，并保留原错误；已经启动的进程不会被终止，launchApp 也不能复用失败的待启动句柄。

稳定错误码包括 `INVALID_REQUEST`（信封无效）、`INVALID_ARGUMENT`（参数无效）、`UNSUPPORTED`（操作未知）、`APP_UNAVAILABLE`、`APP_PATH_UNAVAILABLE`、`PROCESS_INSPECTION_FAILED`、`AMBIGUOUS_APP`、`STALE_APP`、`STALE_SNAPSHOT`、`AX_OBSERVATION_UNAVAILABLE`（观察准备阶段 AX 对象失效或 AX 观察通信失败）、`WINDOW_UNAVAILABLE`、`WINDOW_CHANGED`、`PERMISSION_DENIED`、`BACKGROUND_RESTORE_UNAVAILABLE`（无法在保留键盘焦点的前提下恢复窗口）、`WINDOW_ON_OTHER_SPACE`（辅助功能未暴露位于其他桌面的目标窗口）、`HOVER_UNAVAILABLE`、`FOREGROUND_REQUIRED`（按下鼠标键或移动系统指针要求所选应用在前台且指针位于所选窗口内）、`WINDOW_OBSCURED`（目标点的系统指针被其他窗口或系统界面接收）、`INPUT_BUSY`（已按住的键与请求的操作冲突）、`PANEL_NOT_READY`（输入前系统面板接收方尚不可用）、`COMPANION_REJECTED`（内置伴随程序未通过可执行文件或签名校验）、`COMPANION_START`（伴随 socket、进程启动或就绪等待失败）及 `NATIVE_ERROR`（其余操作系统失败）。错误不保证已分派的部分输入被回滚，Host 不得自动重试输入。

应用选择向 Host 返回授权记录：区分大小写的 Bundle ID 加上 `macos:bundle-id:` 前缀后计算的 SHA-256 摘要、显示名称和可选的可执行文件路径。相同标识的所有安装副本共用授权，包括未签名和临时签名的应用。缺少非空 Bundle ID 时，运行中和未启动应用都对 `macos:executable-path:` 与解析符号链接后的可执行路径计算 SHA-256，仍可保存长期授权。运行中应用的 executablePath 取自 macOS 应用元数据，即使进程从临时代码签名副本运行，也指向已安装的可执行文件；只有没有应用元数据的进程才通过进程路径查询取得。该查询失败时，运行中的有效 Bundle ID 仍可用于授权，记录省略 executablePath；路径可取得时仍须与所选目标一致。两种身份均不可用时，在执行目标操作前返回 APP_PATH_UNAVAILABLE，保留路径查询原因和 errno。PROCESS_INSPECTION_FAILED 表示无法验证进程实例，只有进程检查返回 ESRCH 时才报告进程不存在；两种失败都不触发自动重试。进程号和启动时间只校验存活句柄，不进入已保存身份。Host 从模型结果中移除此记录，并在启动、观察和输入前取得用户许可。此管道协议用于可信 Host 传输，无法隔离另一个已获授权的 shell 进程。

协议声明从[共享协议](../../cua/src/protocol.ts)生成。在仓库根目录运行 `pnpm exec tsx packages/computer-use/cua-macos/native/generate-protocol.ts`，包测试检查生成的 JSON 和 Swift 字段/枚举表。模型参数不包含 Host 资源上限和私有启动续接操作。


-----

<a id="observation-and-input"></a>
## 观察与输入

`getState` 可将 AX 遍历限定到应用所属窗口或嵌套 sheet 的 `windowId`。新的刷新或失败的刷新使同一应用/窗口范围的旧快照失效，其他窗口范围仍可使用。仅当窗口和 sheet 发现阶段未遇到不可读根节点或子对象，且应用所属 CG 窗口没有匹配 AX 界面时，getState 返回空 tree/elements、truncated 为 false 的新快照，仍可截图和坐标输入。窗口位于其他桌面时，getState 改为返回 `WINDOW_ON_OTHER_SPACE`。遍历后重新检查进程生命期、窗口归属、会话未锁定及辅助功能权限。窗口发现中的 APIDisabled 和通信错误仍会失败；不支持或缺失的可选 AX 属性可以产生空观察。不存在或属于其他应用的窗口不会返回空成功结果。遍历中 AX 元素失效与已定位的子项列表缺口共用缩进的 `[One child could not be read.]` 标记，并设置 `hasUnreadableElements: true`；可读的兄弟节点仍会返回。只有自身元数据和动作成功读出的节点才获得 ID；不可读的子项列表条目没有 ID。通过截图查看未知内容。`AXChildren -25200` 使用范围读取恢复有效兄弟节点，整次观察共用额外请求数和时间预算。缺口保留位置但没有元素 ID；无法确定位置时在父节点显示 `[Child list incomplete.]`。未遇到不可读节点或子项列表条目时，macOS 省略 `hasUnreadableElements`；`truncated` 独立表示遍历上限。发现、焦点查询和窗口选择期间的根节点 `invalidUIElement` 错误会被隔离。应用级观察将失效根节点标记为不可读；已匹配的健康窗口仍可读取。焦点查询遇到失效根节点时，`focusedWindowId` 为 null。请求窗口未匹配且根节点或 sheet 发现期间遇到 `invalidUIElement` 时，即使失效对象位于另一个父窗口下，读取仍会失败，因为嵌套 sheet 可以有独立窗口 ID。应用级准备失败时不发布快照。导致范围无法确定的失效元素及观察任一阶段的 AX `cannotComplete` 均返回 `AX_OBSERVATION_UNAVAILABLE`，消息保留失败的 AX 操作和原生错误码。权限、身份、取消和结果格式错误仍使读取失败。重新读状态或使用截图，不重复此前的输入。原生元素目标需要 `appHandle`、`snapshotId` 和字符串 `elementId`。`click` 和 `mouseMove` 可附带 `windowId`。它必须与元素所属窗口或 sheet 一致，对窗口级快照还必须与快照的窗口一致，否则在发送输入前返回 `STALE_SNAPSHOT`。坐标目标使用 `windowId`、`x`、`y`，可以附带来自该窗口或应用的快照。混用元素 ID 和坐标会返回 `INVALID_ARGUMENT`。Host 在发送请求前换算归一化坐标，原生 JSONL 协议会拒绝 `normalized` 字段。原生引用不跨 JSON 传递。刷新窗口列表会释放已关闭窗口的快照。进程身份、快照代次和窗口归属检查不会锁住桌面，用户或应用仍可同时改变状态。

执行时查找目标会沿用读树的范围恢复逻辑。同一请求中的恢复读取共用次数和时间预算。Paste 使用配置的节点数上限，窗口和面板使用原生协议的节点数上限。查窗口时先匹配顶层窗口 ID，再查附属 sheet。只要能确认窗口 ID 和归属，其他子项不可读也能选中目标。Paste 需要搜完整个菜单，确认命令唯一。系统文件面板需要确认接收进程和窗口才能派发点击或新的键盘输入。查找不完整时，Paste 返回 UNSUPPORTED，窗口或 sheet 返回 WINDOW_UNAVAILABLE，面板接收方返回 PANEL_NOT_READY。这些错误说明本次未派发输入，并提示重新观察。

窗口隐藏本身不会使 AX 快照失效。刷新清单时，只有同一窗口 ID 仍存在且观察到的尺寸未变，才能继续使用此前截图的像素坐标。观察到尺寸变化后需要重新截图；窗口销毁后不能继续操作。清单中省略窗口不会阻止按已知 ID 发起输入。窗口归属、尺寸和输入检查仍然生效，成功分派不代表应用已接收。

窗口模式的 `toggleMouse` 在选定的前台窗口内按下当前指针处的鼠标键。成功投递 `moveBy` 拖动后，显式松开和自动清理都使用按下时的窗口内坐标，窗口缩小后也不截断坐标。其他情况下，在当前指针位置松开，即使指针已移出窗口。显式开启 `useSystemInput` 后，helper 通过 HID 发送系统按键事件。同一连接可以在同一窗口按住多个鼠标键，并通过原窗口按任意顺序松开。如果左、中、右键中有键由用户、其他连接或其他窗口按住，新的系统按下请求会返回 `INPUT_BUSY`。在该窗口调用系统 `mouseMove` 时，拖动事件使用仍按住的键中最先按下的一个。

点击在元素中心或给定坐标发送鼠标按下和抬起事件。执行默认 AX 动作用 `invoke`，执行指定动作用 `performAction`。点击、滚动和默认拖动核实窗口归属和边界后，向目标进程和窗口投递事件。事件优先使用 SkyLight，不可用时使用公开的 PID 定向 API；已发送的事件不通过另一 API 重发。坐标是整个窗口左上角起算的 macOS point，包含标题栏。`deltaLinesY` 为正时显示上方内容，为负时显示下方内容；`deltaLinesX` 为正时显示左侧内容，为负时显示右侧内容。每个轴接受 -10 到 10 的整数，至少一个轴非零。helper 直接发送按行计量的滚轮事件。点击和拖动支持左、右、中键及 command/control/option/shift/fn 修饰键，只有左键支持双击。拖动在一个窗口中完成一次按下、移动、抬起，调用方显式提供 durationMs（1..5000）和 steps（1..240）。移动延迟按小数精度分配到各段，按下和抬起的固定等待及调度延迟另计。显式传入 `useSystemInput: true` 的拖动通过 HID 投递，起点及每段移动都要命中目标前台窗口。手势共用事件号，每段携带位移。取消时在最后投递的位置松开鼠标键。

`click.holdMs` 是可选的每次按住时长，单位为毫秒，接受非负整数；0 表示不额外等待。每个连接通过 `maxClickHoldMs` 限制显式按住时长。诊断 helper 的 `--max-click-hold-ms` 选项默认 5000。省略时保留普通点击时长。整个手势占用请求调度槽位；取消、超时和断开连接会中断等待，在释放槽位前发送对应的松开事件。已接收的事件仍然生效，进程被强制终止时无法保证清理。

截图和鼠标输入在精确窗口的 AX 边界查询前后读取 CG 边界，查询期间移动会返回 WINDOW_CHANGED。有效的 AX/CG 边界向外取整后必须一致；已知不一致会在移动、预备事件或按键发送前返回 WINDOW_CHANGED。helper 保留两个坐标来源，不用 AX 几何替换 CG 几何。缺失或无效的 AX 几何仍表示未知，AX 通信、权限和无效元素错误继续传递。无辅助功能权限的截图保留 CG/SCK 检查。声明的 AX 动作不经过鼠标预检，AX 动作失败也不改用鼠标输入。这些读取不会锁住窗口以阻止后续移动，几何检查不激活或抬起窗口。

`typeText` 和 `pressKey` 面向所选进程当前获得焦点的控件，不指定窗口。`pressKey` 向目标 PID 依次发送修饰键和一个主键的按下事件，再逆序释放。操作中途取消也会逆序释放已按下的键。键盘事件直接发给目标进程，绕过全局 HID 队列。按键名由平台定义，使用美式键盘布局的键码；`Numpad0` 和 `NumpadEnter` 等数字键盘名称保留物理键码，`pressKey` 会为美式键盘布局中需要按 Shift 输入的符号加上 Shift。后台鼠标操作可能改变键盘焦点。文本逐个 Unicode 字符输入，不使用剪贴板。LF、CR 和 CRLF 发送一次 Return，制表符发送 Tab。应用保留缩进和焦点导航等正常编辑行为。`typeText` 的每次按下和抬起后等待配置的文本事件间隔；`pressKey` 使用自己的按下与释放节奏，分派完成不证明应用已消费全部事件。取消可能中断部分文本或手势，无法撤销已接收事件。很长的文本可能超过 Host 操作期限。继续输入前应核实应用状态。

`HeldInputs` 在派发前记录请求所属的连接、应用、原进程身份、键码或按钮、释放事件和实际输入方式。重复按键只保留一条记录。显式 up 使用保存的目标和输入方式；进程退出或 PID 身份变化后跳过定向释放。`getHeldInputs` 只报告当前连接的记录，不读取用户物理按键状态。成功结束的程序用该快照生成提醒。程序失败、取消或销毁时，`releaseHeldInputs` 按派发顺序的反序统一释放键盘和鼠标记录。正常程序结束和回合结束不释放输入。`releaseHeldInputs` 返回已派发 up 的记录，用于确认后的清理提醒。连接关闭先等待原生操作停止，再兜底释放。完整击键、文本、点击和拖动保留操作内清理。

所选 helper 应用需要 macOS 辅助功能权限以读取 AX 和输入，需要屏幕录制权限以截图。能力预检和权限错误不授予权限。截图会拒绝在读取图片期间移动或缩放的窗口。无法确认归属的系统面板及仅后台辅助类型的应用不可选择。

仅供 Host 使用的权限操作为 `permissionStatus {}`、`requestPermission` 和 `openPermissionSettings {permission}`，其中 permission 为 `accessibility` 或 `screenRecording`。请求携带本地化的 `instruction`、`backLabel`、`finderLabel`、`unavailableMessage`、`settingsMessage`，以及 100–2147483647 的整数 `pollIntervalMs`。原生引导将 `{application}` 替换为自身应用名。状态返回权限观测、进程诊断和 `launchApplication` 信息。这些操作不出现在模型工具及 `getCapabilities.methods` 中。helper 动态解析 `responsibility_get_pid_responsible_for_pid`，函数签名与 [Chromium](https://chromium.googlesource.com/chromium/src/+/refs/tags/134.0.6998.28/base/process/process_info_mac.mm) 一致，在报告就绪前记录责任 bundle，无法获取时使用自身 bundle。父进程路径不决定授权归属。

观察通过 `AXUIElementCopyMultipleAttributeValues` 读取每个非布局节点的描述属性和子节点。逐属性错误保留单独读取的规则；不支持批量 API 时使用单独读取。值只在本次观察期间保留，输入读取即时属性。应用状态可能在节点之间变化，批量读取不使整棵树具备原子性。

系统文件面板的键盘路由通过所选应用的 AX 焦点 sheet 解析远端接收方。只接受 Apple 的 Open and Save Panel Service，且其焦点祖先链仍须包含已识别的远端窗口。面板的元素点击和坐标点击发送至已核实的系统面板服务窗口。服务窗口的边界必须和所选宿主窗口一致。

键盘修饰键名称是普通字符串。共享对象 API 原样传递名称；macOS helper 接受 `command`/`cmd`、`shift`、`option`/`alt`、`control`/`ctrl` 和 `fn`，未知名称返回 `INVALID_ARGUMENT`。它不解析组合键字符串。

helper 只派发一次 `AXZoomWindow`。如果 `AXUIElementPerformAction` 返回 `kAXErrorAttributeUnsupported`（`-25205`），且派发前后两次读取的同一窗口尺寸均有效且不同，helper 会报告成功。窗口仅移动位置，或在第二次读取后才改变大小时，helper 会保留原错误。如果用户或应用恰好在两次读取之间调整了窗口大小，也会被判为成功。

批量读取控件的布尔状态时，如果系统返回数值，helper 会单独读取该属性。读取树或枚举动作时，某个元素的动作名查询返回一般性 AX 失败，helper 将其视为缺少动作元数据。枚举时跳过无法确认可写性的属性。`invoke` 需要成功查询元素动作才能报告没有默认动作。`setValue` 仅在元素确认 `AXValue` 可写时尝试写入。

`selectText` 要求新近元素快照和可写 AXSelectedTextRange。它匹配唯一的字面文本，可用紧邻的 prefix/suffix 缩小范围，然后选中文本或将光标放在前后。匹配和返回范围采用 UTF-16 偏移。歧义或缺失文本会失败，helper 不改写内容，并重新核实值和选区。AX 文本包含可用的可写性、禁用状态、选中状态和选区信息；AXAccess 持有元素 ID 和原生引用，AXTextFormatter 渲染已观察的值。

`paste` 提供一种纯文本或 HTML 剪贴板格式，调用应用已启用的标准 Paste 菜单命令，并等待剪贴板数据请求。随后仅在所有权标记和修改计数仍匹配时恢复原有格式。Host 通过文件锁串行化不同 helper 的粘贴。maxClipboardBytes 同时限制输入和保留内容，不支持的菜单和过大的数据在分派前失败。后续复制会被保留。取消会尽可能恢复仍持有的剪贴板数据，强制结束不保证恢复，数据请求也不证明目标已完成编辑。 分派完成后，`pasteReadTimeoutMs` 限制等待剪贴板读取的时间。到期返回 `PASTE_NOT_CONSUMED`，关闭延迟数据提供方，并仅在仍持有剪贴板时恢复原内容。该失败不能证明应用以后不会处理已排队的 Paste 命令；决定是否重试前先检查目标内容。

`useSystemInput: true` 将 `pressKey`、`sendKeyEvent` 和支持的鼠标操作派发到系统输入队列。系统键盘按下检查前台应用；释放使用按下时保存的输入方式，即使目标失焦或退出也释放系统键。`click` 和 `drag` 复用已有鼠标配对释放逻辑，在手势外层按下并反序释放系统修饰键。系统模式拒绝再次按下已经持有的键，防止释放其他输入的按键。

默认情况下，`mouseMove` 通过同一窗口内启用的控件或祖先声明的 `AXShowAlternateUI` 和 `AXShowDefaultUI` 展开或恢复界面。按坐标查找元素时，若辅助功能返回 `kAXErrorCannotComplete`，helper 在 AX 消息和请求时限内最多重试两次。查询命中元素的窗口编号返回 `kAXErrorIllegalArgument` 时，helper 改用该元素的 `AXTopLevelUIElement` 或 `AXWindow` 属性查找编号。出现以下任一情况时，在发送输入前返回 `HOVER_UNAVAILABLE`：辅助功能在该坐标取不到元素，例如坐标不在该应用任何窗口内，或位于其他桌面的窗口中；或找到了元素，但目标及其祖先均没有同时声明这两个动作的启用控件。对位于其他桌面的窗口，错误消息建议改用当前桌面的窗口或请用户切换桌面。Host 根据本会话的授权或免询问配置决定本次悬停的路径，再向 helper 传入 `useSystemInput`。传入 `moveBy: true` 时，helper 写入 `mouseEventDeltaX` 和 `mouseEventDeltaY`，按下、拖动和松开事件使用同一个鼠标事件编号。默认只发给选中窗口，只有显式传入 `useSystemInput: true` 才使用系统输入。`prepare` 帧中没有目标坐标。

开启后，系统指针路线会检查前台应用和坐标命中的窗口。目标属于后台应用时返回 `FOREGROUND_REQUIRED`。错误建议取决于窗口：窗口位于其他桌面时，建议改用当前桌面的窗口或请用户切换桌面；否则建议调用 `app.activate()`，应用已在前台时建议执行已声明的 `AXRaise`。窗口定向的 `toggleMouse` 给出相同建议，窗口已关闭时先返回 `WINDOW_UNAVAILABLE`。目标点被其他窗口接收时返回 `WINDOW_OBSCURED`，消息会指明遮挡来源：程序坞、位于应用窗口之上的窗口、其他应用的窗口，或所选应用的另一个窗口。消息还会用同一种命中测试测出所选窗口被遮挡的部分，以千分比归一化坐标报告；激活无法露出目标点时，消息会给出适用于被拒绝输入的替代做法：`click`、`mouseMove` 和 `drag` 可改用窗口定向投递；`toggleMouse` 在两种路线下都在当前指针处按下，需先移动指针。返回值 `hoverRoute` 和 `systemPointerMoved` 说明走了哪条路线以及是否移动了可见光标。悬停不会按下鼠标，也不会在读取后还原光标。后续输入可能中断悬停。点击只在目标点发送按键事件，不先在窗口外点击。


-----

<a id="verification"></a>
## 验证

桌面检查要求给所选 helper 授权：正式版声明名称 `DSH Computer Use`，开发版声明名称 `DSH Computer Use Dev`。以系统提示为准，临时签名重建后可能需要重新授权。`--helper` 指向该应用内的可执行文件。裸二进制仅用于旧版本对比，不支持作为当前 helper 的覆盖路径。

运行 `python3 packages/computer-use/cua-macos/native/tests/startup_e2e.py`，通过 LaunchServices 检查启动即退出、原始错误传递、过期就绪记录拒绝，以及卡住的新实例退出。检查使用自建应用，不申请系统权限。发布单元测试模拟签名；`build:native` 调用真实的 `codesign --verify --strict`，`launcher_identity_e2e.py` 验证 LaunchServices 授权归属。

使用 `python3 packages/computer-use/cua-macos/native/tests/test_swift.py` 通过选定 Apple 工具链的 Swift Testing 框架和运行时路径执行离线单元检查；使用 `python3 packages/computer-use/cua-macos/native/tests/protocol_e2e.py` 检查 JSONL 接纳、有序回复和 EOF 退出，不执行桌面操作。应用与协议端到端检查接受 `--helper` 以选择单独构建的对比二进制。 `python3 packages/computer-use/cua-macos/native/tests/test_build_app.py` 验证应用发布、开发版构建、已签名目录复用、签名失败和损坏副本拒绝。开发者签名工具的单测由 `scripts/cua-macos-signing.spec.ts` 执行；真实签名验证命令见[开发者签名 skill](../../../../.agents/skills/dsh-cua-macos-signing/SKILL.md)。

运行 `python3 packages/computer-use/cua-macos/native/tests/shared_helper_e2e.py --helper /absolute/helper`，通过测试自建的 AppKit fixture 核实并发启动、共享服务 PID、独立句柄、同一应用交接、请求级截图期限、连接清理和信号退出。需要已经给所选的正式版或开发版 helper 授予辅助功能和屏幕录制权限。`--without-desktop` 将检查限定为协议与进程生命期。

在已解锁的 macOS GUI 会话中运行 `python3 packages/computer-use/cua-macos/native/tests/application_consent_e2e.py --helper /absolute/helper`，需要可用的 Apple Swift 编译器。它创建并清理自己的 AppKit 应用和独立 GUI 进程，检查元数据替换、冷启动与直接启动、授权期间启动一个或多个实例、已有句柄冲突、共用 Bundle ID、独立程序重启后的持久路径身份，以及删除运行中可执行文件后的选择行为。默认身份检查不需要辅助功能或屏幕录制权限。添加 `--desktop` 可读取完整测试应用的控件，通过状态文件验证 AX 按钮点击，截取窗口，并记录删除可执行文件后的观察结果；此模式要求已有两项系统权限。

在 GUI 登录会话中运行 `python3 packages/computer-use/cua-macos/native/tests/launcher_identity_e2e.py`，验证两个嵌套 GUI 启动器启动 helper 后，授权归属仍为 helper 自己，多条连接得到相同名称和图标。检查自行创建应用并清理 LaunchServices 注册，不申请辅助功能或屏幕录制权限。 运行 `python3 packages/computer-use/cua-macos/native/tests/nested_application_e2e.py`，用独立签名的测试应用验证 helper 在外层 `.app` 之外保留签名发布、并发发布和服务退出。

运行 `python3 packages/computer-use/cua-macos/native/tests/action_inventory_e2e.py --helper /absolute/path/to/helper`，对照八个控件的 AX 系统查询结果，逐项查询参数，并验证两个自定义回调、滑块写入和文本视图中两段不相邻的选区。

运行 `python3 packages/computer-use/cua-macos/native/tests/floating_windows_e2e.py --helper /absolute/path/to/helper`，验证独立浮层的发现、截图、实际点击，以及隐藏、调整大小和销毁后的行为。

在程序坞常驻主显示器底部时运行 `python3 packages/computer-use/cua-macos/native/tests/dock_obscured_e2e.py --helper /absolute/path/to/helper`。它把自有窗口放到程序坞下方，验证在那里的系统点击、悬停和拖拽都返回带遮挡区域的 `WINDOW_OBSCURED` 且不投递任何事件，同时验证同一点的窗口定向点击和程序坞上方的系统点击都能收到。该检查会移动系统指针。

构建并解锁 Mac 后运行 `python3 packages/computer-use/cua-macos/native/tests/axless_e2e.py`，验证应用移除并恢复 AX 根节点的窗口。检查需要已有辅助功能/屏幕录制权限，会拒绝过期元素 ID，捕获无 AX 窗口，通过 fixture 状态文件核实坐标点击，并检查恢复。不会修改系统权限设置。

运行 `python3 packages/computer-use/cua-macos/native/tests/observation_benchmark.py --reference-helper /absolute/reference --candidate-helper /absolute/candidate --artifacts /private/evidence`，对比同一自建 AppKit 窗口中 35 行和 400 行合成内容的完整观察。每个 helper 先预热一次，再交替测量三次。除 helper 生成的应用和快照 ID 外，结果字段必须一致。报告保留原始耗时、字节数、哈希和回复，不设置 CI 性能阈值，也不声称内存表现。fixture 启动可能激活应用。运行时避免其他桌面自动化或编译任务。

使用 `--panels-only` 验证通过文档窗口操作 sheet 控件时会返回该 sheet 的窗口 ID，并验证选择 sheet 后能读取该控件。fixture 窗口可加入应用集合，避免 Stage Manager 在后台输入时缩小它们。使用 `e2e.py` 或 `electron_e2e.py` 的 `--hover-only`，可独立于键盘和文件面板场景验证悬停。为 `e2e.py` 加上 `--alternate-hover` 可验证 AX 展开、进入子控件、点击和移出，并采样确认系统指针不变。`--input-overlays` 验证穿透鼠标的覆盖窗口允许悬停、拦截输入的覆盖窗口拒绝悬停且不移动指针。

构建后运行 `python3 packages/computer-use/cua-macos/native/tests/e2e.py`，操作一个隔离的双窗口 AppKit fixture。fixture 独立记录按钮计数、Unicode 文本、实际滚动位置、右键回调和拖动释放位置。滚动、右键按下/抬起和拖动按下/抬起计数每次手势必须恰好增加一次。检查还验证真实 NSOpenPanel sheet、路径输入的键盘路由和选中文件 URL，并覆盖范围内快照替换、截图尺寸、过期应用清理和 EOF 退出。`--artifacts DIRECTORY` 写出仅包含 fixture 的截图和私有协议记录；协议记录包含运行中应用清单，不用于公开发布。加上 `--selection-only` 后，测试会缩放并还原第二个窗口，用测试应用记录的尺寸核对两个窗口。 加上 `--ax-diff-only` 可验证按需返回树差分、当前快照 ID、窗口隔离、完整树请求，以及选项变化、截断或失败后的比较基准重建。

Blender 键盘检查使用 `python3 packages/computer-use/cua-macos/native/tests/blender_keyboard_e2e.py --blender /absolute/path/to/Blender.app/Contents/MacOS/Blender`。它以独立用户目录启动一个采用出厂配置的 GUI，观察 Text Editor 的实际文本、选区和修饰键标志，检查 Command+A 替换、Shift+Left 选区及修饰键释放后的普通输入。需要解锁的 macOS 会话和辅助功能权限。测试会激活自建实例，运行时避免并发桌面自动化。`--helper` 选择以前兼容的二进制作为反例对照，`--artifacts` 指定新建私有证据目录的父目录。不下载 Blender 运行时。

文本节奏对比使用 `native/tests/text_input_benchmark.py`，参数为 `--reference-helper`、`--candidate-helper`、`--blender` 和 `--artifacts`。它在新建的 Blender Text Editor 中输入相同的 200/2000 字符合成文本，要求包括中文、emoji 和换行在内的完整文本一致。重复的 `--reference-arg` / `--candidate-arg` 选项选择 helper 启动参数。原始请求和已核实效果的耗时包含观察发布延迟，不含启动耗时；这些手动测量没有 CI 性能阈值。

隔离的 Electron/Chromium 检查使用 `python3 packages/computer-use/cua-macos/native/tests/electron_e2e.py --electron /absolute/path/to/Electron.app/Contents/MacOS/Electron`。省略 `--electron` 时使用桌面工作区已安装的运行时，检查不下载 Electron。渲染器禁用 Node 集成，启用上下文隔离和 Chromium 沙箱，使用独立 userData/sessionData/log 目录及本地 fixture 页面。渲染器的点击/输入事件通过主进程写出独立观察，测试动作仍通过原生 helper 执行。AX 轮询等待 Chromium 辅助功能启用后的真实控件。原生和 Electron 子进程组由测试持有，在删除临时文件前停止。可选产物包含仅有 fixture 的截图和私有请求记录。

运行 `python3 packages/computer-use/cua-macos/native/tests/capabilities_e2e.py --helper /absolute/helper --artifacts /private/evidence`，通过隔离的 AppKit 接收方验证未运行应用的发现和启动、Unicode 选区、多行纯文本/HTML 粘贴、带修饰键的中键手势、W 和 D 同时按住时的事件顺序及数字键盘键码。需要已有辅助功能/屏幕录制权限，接收方实际状态与分派结果分开记录。添加 `--system-input-only` 可验证系统点击、快捷键、前台接收窗口观察到的独立按键状态，以及取消后的鼠标和修饰键释放。添加 `--keyboard-only` 可用后台窗口验证 W、D 同时按住两秒、单独释放 D 和收尾时释放 W。添加 `--click-only` 可在后台测试窗口中验证按住时长、AX 路由和取消、超时后的松开事件，不发送键盘或剪贴板输入。 使用 `--drag-only` 可验证后台目标在按下前被拒绝，以及前台拖动的事件顺序、按键状态和两轴位移。测试在第一次移动后取消，核对只在最后投递的位置释放一次。 使用 `--toggle-only` 可检查三种按键各自的按下和松开、指针移出后的松开，以及调用前后的光标位置。使用 `--motion-only` 检查按下左键前、按住期间和松开后收到的位移量。该检查会临时移动系统指针。

运行 `python3 packages/computer-use/cua-macos/native/tests/paste_e2e.py --artifacts /private/evidence`，验证自有 AppKit 应用在后台接收 Paste 动作但不读取数据时返回 `PASTE_NOT_CONSUMED`，以及前台读取同一次粘贴后成功。测试要求 Mac 已解锁并已授予辅助功能权限，只激活自有的两个应用，并独立记录收到的动作和文本以核对 helper 回复。

-----

## 延伸阅读

- [macOS 提供方](../README.zh.md)

## 开发备注

无。
