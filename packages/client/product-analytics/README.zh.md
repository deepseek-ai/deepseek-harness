---
description: "配置桌面与 Web 产品埋点及其公共字段。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-product-analytics

[English](README.md) | 中文

## 概述

桌面端与 Web 默认上报交互事件和会话压缩事件，无需登录 DeepSeek 账号。两端均携带可用的 Host 身份与环境字段。桌面端还会产生原生事件。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用本包

桌面端和 Web 同时装配 Analytics 与必需的 Telemetry 导出器。`product-analytics` settings 命名空间持有动态 `enabled` 字段，默认 `true`，通过现有 Cordis Config / settings 机制配置，暂不提供用户操作入口。两端启动时，若 `DSH_TELEMETRY_DISABLED` 非空，就不装配这两个产品埋点服务。否则，只有 `DSH_TELEMETRY_MODE` 包含 `PRODUCT` 才装配。未设置或为空时默认为 `FEEDBACK,PRODUCT`。单独设置 `PRODUCT` 只上报产品事件，`FEEDBACK` 或其别名 `FEEDBACK_ONLY` 只允许主动反馈时上传会话，`DISABLED` 关闭两者。运行时关闭采集后不启动环境查询、不读取埋点身份、不接收新事件；导出器仍保持挂载，已入队事件可以继续导出。会话反馈遥测采用独立策略。

渲染端和 Electron 通过现有认证流订阅 Host 策略变化及重连后的值；Electron 在原生启动上报前还会读取初始策略。欢迎窗口通过 IPC 获取当前策略。Host 在接收事件及读取环境和身份后都检查当前 volatile 配置。`DSH_PRODUCT_ANALYTICS_OTLP_URL` 可覆盖导出目的地，用于隔离的接收端。[导出器](../../host/product-telemetry-otel/README.zh.md)负责批量发送、重试和退出时的交付。

Host 按运行中的 profile 为每条产品事件写入公共属性 `attributes.client_type`，取值为 `web` 或 `desktop`。导出结果缺少 OTel 资源属性时，可用这个字段按端分组。

Web 使用 `deepseek-harness-web` 和 dsh 运行版本标识资源。共享交互包括发送消息、切换模型和模式、分支会话、导航和插件管理。各事件保留已有业务字段，如会话或消息 ID、模型名和插件名。Web 的 `app_version` 取 dsh 运行版本。环境和设备记录来自运行 dsh 的主机，远程访问时可能与浏览器所在设备不同。没有启动器版本号的 Web Worker 预览环境不挂载埋点及其导出器。

### 公共字段

每条事件携带可用的 `device_id`、`user_id` 和 `app_version`，以及来自共享 [`@deepseek-ai/dsh-host-environment`](../../telemetry/host-environment/README.zh.md) 包的一份静态主机快照。该快照提供 `os_name`、`os_version`、`os_version_full`、`os_build`、`os_arch`、`app_arch`、`cpu_model`、`cpu_logical_count`、`cpu_physical_core_count`、`memory_total_bytes`，以及在来源失败时按字段名排序的 `missing_fields` 标量；字段来源、取值范围和失败原因由该包负责。身份复用现有登录记录，不创建设备标识；每条事件通过 `deepseekAccount.getDeviceIdentity()` 读取身份。静态环境采集独立于身份读取。不发送单独的环境事件；排除 API key、账户令牌、提示词、模型回复、主机名和机器 UUID。


首次启用状态下的事件接收采集这一份快照；并发和后续事件复用成功字段及失败状态，直到插件重新挂载或 Host 重启。事件接收等待采样，调用方异步提交；启动不等待采集。后续事件仍能反映身份变化。每条元数据命令具有可配置的 `environmentQueryTimeoutMillis` 期限（5,000 毫秒）和每路输出的 `environmentQueryMaxOutputBytes` 上限（16,384 bytes）。卸载取消命令并等待子进程关闭；禁用或卸载后的事件接收不会发送迟到结果。

Electron 将构建内联的 `DSH_CLIENT_VERSION` 传给 Host；埋点与导出器复用这一客户端版本，导出器要求该值存在。[桌面组合](../../bundle/web-app/README.zh.md)负责批量发送与超时配置，包括达到关闭期限时的取消行为。

### 交互事件

认证事件仅覆盖原生欢迎页；通过 API Key 进入工作区后再登录的场景不在采集范围内。[事件类型](src/events.ts)定义名称和允许的字段。页面曝光按实际进入可见页面计数，包括重新显示的原生欢迎窗口；onboarding 短暂进入加载状态不会重复计算同一页面曝光，关闭 onboarding 弹窗上报 `button_name=close`。有余额时的继续按钮使用 `continue`。消息提交保留最初发生时间，并在异步命令裁决前采集 `msg_type=default|queue|steer`、模型、显式思考强度和 `run_mode`；仅普通消息路径在引用序列化之前上报，已处理或认领的命令不计入。后续序列化、附件处理或发送失败不撤销此次计数，排队后的执行也不重复计数；纯附件提交遵循相同规则。计划模式优先于活跃目标。采集和上报异常不会中断提交。消息提交以及模型或思考强度切换在空白会话中均省略 `session_id`。模型与插件切换仅在变更被接受后上报。分叉事件携带已创建的子会话 ID 和来源 ID，在可选的子会话标题更新前上报；创建失败不产生事件。

只有 `plugin_toggle` 携带 `plugin_type`：插件条目使用 `plugin`，插件包使用 `bundle`。安装通过 `is_success` 表达结果；取消使用 `is_success=false` 和 `error_reason=user_cancelled`，恢复查询确认无结果时使用 `is_success=false` 和 `error_reason=unknown_result`。耗时单位为毫秒，从点击安装开始，到最终结果结束，包含校验、检查输入和内部源重试。`input_value` 仅保留 registry 包标识和普通版本；Git 输入记为 `[git]`，其他 URL 记为 `[url]`，路径及无法识别的输入记为 `[path-or-other]`。点击和结果均使用脱敏后的值。重新打开已隐藏的安装弹窗会再次计为 `plugin_add_button_click`。`is_builtin` 表示由安装供应（`installed=false`），不表示 profile 是否显式依赖该包。显式批准构建后的重试开启新的一次尝试。需要重启视为成功。临时断线保留待定操作；只有恢复查询确认没有结果时才上报 `unknown_result`。

### 导航、模式与新会话事件

官方导航上报新会话、插件、自动化任务和“更多”的点击及其实际位置：`sidebar`、`sidebar_more` 或 `titlebar`。从左侧栏“更多”菜单打开自动化任务计为 `sidebar_more`，不计为侧栏直接点击。历史上不带 `position` 的 `sidebar_menu_click` 记录保持未归属。“更多”菜单动作区分左侧栏、会话和右侧栏区域。不采集第三方入口标识和自定义预设名称。

模式选择器中被接受的不同选择上报为直接切换：未绑定会话时的暂存选择，或空白会话中 Host 已应用的选择。自定义来源模式记为 `other`，只上报内置目标。默认值修改、自动回退、恢复和创建插件和会话模式的入口均不计入。每次切换记录操作时已知的代码工作工具设置；设置未知时不上报。`code_work_view_toggle` 在该设置修改成功时上报。

`send_button_click` 携带 `is_new_session`（提交时会话仍为空白会话时为 true）和 `agent_preset`（会话预设，取 `creator`、`chat`、`ptc`、`minimal`、`standard`，自定义预设为 `other`）；预设未知时省略 `agent_preset`。采集端在 OTLP 日志记录上接收 `eventName`，业务字段位于其 `attributes`；仓库代码不提供数仓表或看板。

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

客户端订阅 Host 策略。两端接收相同的[产品事件](src/events.ts)。会话开始压缩时，Host 上报 `context_compression`，携带会话 ID 和手动或自动触发方式。Host 在查询身份与环境后再次检查采集开关。

</details>

<a id="model-experience"></a>
## 模型体验

无；埋点不增加模型上下文或会话事件。

#### KV 缓存影响

无；采集不修改模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

交付采用尽力而为的方式。

- 环境仅采样一次：启动期间的资源争用可能导致超时，并缓存到本次运行结束。`missing_fields` 表示采样失败，不表示硬件缺失；后续事件不重试。部署可提高查询期限；重新挂载或重启会再次采样。
- 关闭只停止新采集，不清空导出器队列。
- 渲染进程的发送失败会被丢弃，导出器没有持久化待发队列或数据仓库确认。
- 原生启动事件等待 Host 认证完成；若进程在 Host 就绪前失败，则无法上报启动事件。

### 开发备注

无。
