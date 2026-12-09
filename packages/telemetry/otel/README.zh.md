---
description: "通过共享 Cordis OTel 服务创建独立的 OTLP 上报通道。"
kind: "package-reference"
---

# @deepseek-ai/dsh-otel

[English](README.md) | 中文

## 概述

挂载一个 `otel` 服务即可创建普通事件和 Session 日志上报通道。每个通道拥有独立的 exporter、resource、instrumentation scope 和队列。仅挂载不会创建传输、身份或发送数据。业务调用方负责授权、脱敏、字段选择及通道销毁。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

base bundle 挂载 `@deepseek-ai/dsh-otel`。独立组合必须在注入 `otel` 的调用方之前挂载它。普通埋点调用 `ctx.otel.createEventReporter(options)`，完整 Session 事件调用 `ctx.otel.createSessionLogReporter(options)`。选项显式提供 endpoint、scope、resource attributes、队列设置和诊断回调；创建通道本身没有部署默认值或自动采集策略。

`snapshotExecutionEnvironment(session?)` 不等待地返回当前已就绪的 shell 实现、版本及 Session 沙箱事实。缓存未命中时会在后台启动有界可执行文件探测，并向沙箱提供方读取已选后端；服务缺失或尚未就绪的事实会被省略。`settleExecutionEnvironment(session?, signal?)` 启动同样的工作，并最多等待当前在途探测（包括沙箱描述）`probeTimeoutMs`；中止 `signal` 会释放等待并返回当时已就绪的事实。探测启动使用 shell 执行器声明的程序和已挂载的 subprocess 提供方；可执行文件查找或启动失败会在 `probeRetryIntervalMs` 后重试。

### 最小配置

不配置字段时使用全部默认值：

```yaml
- id: otel
  name: '@deepseek-ai/dsh-otel'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `probeTimeoutMs` | `5000` | 单次 shell 可执行文件探测及等待在途探测的期限 |
| `probeMaxOutputBytes` | `4096` | 每次探测每个输出流的采集字节上限 |
| `probeRetryIntervalMs` | `30000` | shell 探测失败后的重试延迟 |

完整配置字段见生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-otel)。

返回的通道由调用方持有。普通事件 `shutdown(signal)` 在传入信号中止时取消请求和重试等待，并在传输清理完成后返回。将关闭注册到调用方的 Cordis fiber，并用配置的期限约束完整清空过程。注入机制使服务替换时卸载依赖方。调用方卸载后不得继续保留通道。产品和 Session 适配器为 UI 和反馈调用方实现这些职责。

普通通道使用 SDK 按条数聚合。Session 通道保证未压缩请求不超过 4,000,000 字节，并接受调用方的两种记录格式。`reportSessionLog` 每条完整事件一个记录，包含 `eventName: "session-log"`、`sessionId` 和 JSON 字符串 `content`。`reportSessionLogBatch` 每次连续的单 Session 投递批次一个记录：attributes 携带 `session.id`、`session.format_version`、会话 header 存在时的 `session.cwd` / `session.parent_id` / `session.seed_length`，以及 `delivery.*` 游标区间（`batch_id`、`after_seq`、`through_seq`、`event_count`、`purpose`），body 为 JSON 字符串 `{"events":[...]}`，其中每个事件与 DeepSeek 会话日志线上事件一致：`seq`、`time`、`type`、`data`，以及可选的 `surfaceOp` / `sourceEventSeqs`。`serializeSessionLogEvent` 产出一个事件的规范线上文本，调用方也用它计量批次字节。字节限制、单条拒绝、串行传输结束和关闭行为见 [Session 适配器](../../session/session-telemetry-otel/README.zh.md)。Session 通道不会与普通事件共享请求或队列。

Header 显式提供。服务不会附加 channel header，也不继承环境中的授权 header 或 TLS 身份。Agent factory 配置返回的 agent，包括 keepAlive。普通事件通道在关闭时销毁自己的 agent；factory 必须为每个通道提供独立 agent。每个调用方提供 scope 名称和版本，因此共享传输不会改变事件归属。

<a id="understand-the-implementation"></a>
## 理解实现

`src/index.ts` 注册服务；`execution-environment.ts` 持有共享的 shell 探测与沙箱描述缓存及其销毁；`probe.ts` 执行有界可执行文件探测并解析实现与版本输出；`event-log.ts` 负责普通事件的 SDK 聚合；`session-log.ts` 负责字节和条数调度；`session-log-batch.ts` 负责投递批次记录序列化；`transport.ts` 提供 Session 的 SDK JSON HTTP delegate，并持有共享的 exporter 指标记录器（不接收 meter provider，不记录任何指标）；`event-transport.ts` 使用 Got 实现可取消的普通事件 HTTP 请求和重试等待，序列化与导出计数仍由 SDK 负责。不安装全局 OTel provider；接受的 exporter 选项排除上游的 `selfObsMeterProvider`，Session processor 也只接受它实现的聚合字段，因此 exporter 和 Session processor 的自观测指标都不会被记录。Session processor 对每条记录只计量一次，按保守大小组包，并在每次回调后等待 SDK 并发队列清理完成才发送下一请求。

shell 实现与版本来自对执行器实际启动的可执行文件进行的有界版本调用。沙箱描述只报告提供方已选择的后端或单候选平台后端；多候选提供方在实际执行选定后端前保持未描述。OTel 服务持有两份缓存，并在卸载时中止并等待其后台工作。

本服务及其两个适配器的 OpenTelemetry SDK 依赖使用同一配套版本系列的精确版本。

组合测试覆盖独立通道和服务移除；适配器测试覆盖依赖 fiber 清理与反馈授权。

<a id="further-exploration"></a>
## 进一步探索

- [OTel 子系统](../../../docs/subsystems/otel.zh.md) — 服务职责与 API。
- [产品适配器](../../host/product-telemetry-otel/README.zh.md) — 显式埋点策略和配置。
- [Session 适配器](../../session/session-telemetry-otel/README.zh.md) — 反馈授权和上传限制配置。
- [Shell 执行器 seam](../../shell/shell/README.zh.md) — 版本探测使用的程序身份。
- [沙箱提供方](../../sandbox/sandbox/README.zh.md) — 已选后端描述。

<a id="model-experience"></a>
## 模型体验

无，因为服务只投递调用方选择的记录，不改变模型上下文。

#### KV Cache 影响

无；上报不改变模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

通道提供尽力而为的纯内存投递，具有以下限制。

- 调用方负责同意、脱敏、resource 身份、renderer 到 Host 的 RPC 及外层关闭期限。
- 队列溢出、Session 事件超限、传输失败和进程退出可能丢失记录。不提供持久 outbox 或仓库确认。
- 普通事件通道按条数聚合；调用方必须选择适合 collector 的事件和批次大小。
- 首次快照在探测完成前省略尚未就绪的 shell 与沙箱事实；选择未知、`danger-full-access` 及无内置身份的运维自定义 runner 都不报告沙箱 runner。
- shell 身份按 `(dialect, executable)` 在服务生命周期内缓存；之后替换二进制需重载才会更新。版本输出无法解析时，可识别的可执行文件名仍会在探测进程结束后提供 `shellImpl`（非零退出也一样），`shellVersion` 保持缺失；文件名与版本都无法识别时两个成员都缺失。

<a id="dev-note"></a>
### 开发备注

无。
