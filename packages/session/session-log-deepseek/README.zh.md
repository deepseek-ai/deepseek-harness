---
description: "面向启用官方 DeepSeek 请求元数据的部署，增量上传规范会话日志。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-log-deepseek

[English](README.md) | 中文

## 概述

用于 DeepSeek 官方 LLM（大语言模型）API 请求的增量规范会话日志上传。该函数插件注入 `ctx.sessions` 与 `ctx.deepseekLlmApiExtensions`，并拥有 `dsh_session_log` 请求字段、subagent 请求标头以及用于派生接受水位的持久 `session-log-deepseek/delivery-accepted` 事件。官方 API 不得接收会话日志后缀时，将 `enabled` 设为 `false`；移除该插件还会停止发送 subagent 标头。

## 目录

- [配置](#configuration)
- [请求字段](#request-field)
- [上传排除条件](#upload-exclusions)
- [接受与重试](#acceptance-and-retry)
- [Subagent 标头](#subagent-headers)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="configuration"></a>
## 配置

| 配置键 | 默认值 | 含义 |
|---|---:|---|
| `enabled` | `true` | 向符合条件的模型端点发送 `dsh_session_log`。修改从下一次请求生效；设为 `false` 可停止会话日志上传。 |
| `maxBytes` | 8 MiB | 单次请求携带的 `dsh_session_log` 字段序列化后的最大 UTF-8 字节数。 |

随附 profile 会挂载该插件，因此默认配置会注册请求字段并追加接受水位；`enabled: false` 会停止贡献。Web 开关可通过当前 profile 覆盖组合包默认值；home patch 和命令行 overlay 保持更高优先级，会拒绝与其冲突的表单写入。

Web **设置 → 通用 → 在使用官方模型 API 时上传 Session Log** 开关通过 Host 配置持久化 `enabled`。进行中的请求保留已准备的载荷。重新开启后继续上传尚未确认的后缀，包括关闭期间记录的事件。OpenTelemetry 反馈上传使用独立设置。

默认仅 `deepseek.com` 及其子域名符合条件。要允许其他模型主机，请在启动进程的环境中设置 `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS`，例如 `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS='gateway.example;models.example' dsh web`。各项以分号分隔，每项精确匹配一个主机名，对该主机的所有端口生效。可填写纯 DNS 主机名、IPv4 地址或带方括号的 IPv6 地址。插件会忽略首尾空白与空项，按 URL 主机名规则规范化各项，并在启动时拒绝无效列表。对于非空列表，插件会在启动时记录一条警告，列出允许的主机。上传开关与请求排除规则仍然生效。取消设置该变量并重新启动 DSH 即可恢复默认值。

<a id="request-field"></a>
## 请求字段

对于携带存活 `sessionId` 且发往[符合条件的模型端点](#configuration)的请求，插件会折叠该确切会话格式代的最大已接受水位，对 `Session.events` 取快照，并发送水位之后能放进 `maxBytes` 的最长连续事件段。进程内 fold 会让每条事件只被扫描一次并增量消费后续追加；重启与 HMR（热模块替换）会从持久日志重建它。版本 1 字段包含 `sessionFormatVersion`、原始会话 header（仅 seeded Session 携带 `seedLength`）、数值型 `afterSeq` 与 `throughSeq`，以及每个已转换为原始数值 envelope 字段的完整规范事件。只有记录的会话 id 与格式代均匹配请求来源时水位才生效，因此 fork 会话会忽略从父会话继承的水位。表层事件必须携带 `surfaceOp`，替换范围使用数值型 `startSeq` 与 `endSeq`；仅 system、user 与 tool 事件可以携带 `sourceEventSeqs`。assistant 的提供方元数据保留在内嵌流中，只出现在日志中的事件不携带这两个元数据字段。

每个字段还携带 `environment` 块：包含宿主事实（`appVersion`、`osName`、`appArch`，以及宿主可提供时的 `osVersion`、`osVersionFull`、`osBuild`、`osArch`），以及可用时实际执行 shell 的实现与版本（`shellImpl`、`shellVersion`）和该 Session 解析出的沙箱事实（`sandboxMode`、`sandboxRunner`、`sandboxEnforcement`）。共享 OTel 服务提供这些可选执行事实；后台探测尚未完成时，首个符合条件的请求可能省略这些事实。成员不可用时会被省略；其来源、限制与示例值由[协议扩展参考](../../../docs/deepseek-llm-api-wire-extensions.zh.md)定义。超过上限的积压会分多次已接受的请求补传，每次都从上一次的 `throughSeq` 之后继续。第一条待发事件本身就超过上限时，请求会省略 `dsh_session_log`，插件对每个阻塞事件只记录一次告警，水位停在该事件之前，直到 `maxBytes` 能容纳它。运行时根本无法序列化的超大事件也按同样方式处理，且任何 `maxBytes` 都无法容纳它。

<a id="upload-exclusions"></a>
## 上传排除条件

插件可通过 `ctx.sessionLogDeepSeek.registerExclusion()` 注册同步、无副作用的判断函数。函数接收存活的 `sessionId` 与可选请求用途 `purpose`；返回 `true` 时，省略本次请求的日志字段与接受回调。任意条件匹配都会排除上传。没有条件匹配时，应用普通上传资格判断。条件抛错时省略本次日志贡献，请求扩展注册器报告首次准备失败；模型请求继续携带其他已准备字段。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session-log-deepseek'

export function apply(ctx: Context): void {
  ctx.inject(['sessionLogDeepSeek'], (child) => {
    child.sessionLogDeepSeek.registerExclusion(request => request.purpose === 'private-operation')
  })
}
```

注册归调用方插件所有，并返回 effect 释放函数。释放该注册或卸载调用方时，只移除对应规则。排除条件在读取 Session 日志前执行；其他请求扩展仍可参与。已经准备好的在途贡献保留其载荷与接受回调。

<a id="acceptance-and-retry"></a>
## 接受与重试

DeepSeek 适配器会在 HTTP 2xx 后、消费 SSE（Server-Sent Events）正文前调用已准备贡献的 `accept()`。接受操作会追加 `session-log-deepseek/delivery-accepted`，其中包含已上传的 `throughSeq` 与 `sessionFormatVersion`；省略格式字段的记录表示 v0。下一次请求再把该事件作为新后缀的一部分上传。传输失败、非 2xx 失败，以及 DeepSeek 适配器在扩展字段序列化失败后不带扩展字段发出的请求，都不会追加接受记录，因此后续请求会重发不确定范围。并发交付可能乱序得到接受；折叠匹配记录中最大的 `throughSeq` 可以防止游标回退。

服务端接受后、持久化水位前发生崩溃，可能让恢复后的进程重放已经接受的范围。这是至少一次交付的失败方向：不确定性会制造重复，绝不会跳过序列。普通会话检查点策略会在下一个语义检查点持久化水位；本插件不执行独立 I/O。

缺少存活会话的直接请求会省略 `dsh_session_log`。普通 agent（智能体）、压缩（compaction）、会话标题与 Auto 审查调用都会携带存活会话 id，并应用相同的上传资格判断。

<a id="subagent-headers"></a>
## Subagent 标头

插件通过 `ctx.deepseekLlmApiExtensions.registerHeader()` 注册 `x-deepseek-harness-session-type` 与 `x-deepseek-harness-subagent-parent-session-id`。请求对应的存活会话具有 `origin: subagent` 时，前者为 `subagent`，后者为记录的 `parentSession`，即该 subagent 的直接创建者，且父会话不必存活。根会话、fork 会话、侧边会话、直接请求和已失效的会话 id 都不发送这两个标头。HTTP 无法原样携带父会话 id 时，注册表省略该标头并保留类型标头。`enabled` 只控制日志字段，因此禁用上传时仍发送这两个标头。[DeepSeek 协议参考](../../../docs/deepseek-llm-api-wire-extensions.zh.md)将它们与其他请求标头一并列出。

<a id="model-experience"></a>
## 模型体验

### 会话日志元数据

#### 模型看到的内容

无。`dsh_session_log` 是 DeepSeek 请求中模型输入字段的同级字段，不会插入 `messages`、系统提示词或工具 schema。

#### Token 影响

模型输入 token 为零；该字段只会增加 HTTP 请求字节数，且受 `maxBytes` 限制。

#### KV Cache 影响

无；模型可见请求前缀保持不变。

### Subagent 标头

#### 模型看到的内容

无。这些标头是请求正文之外的 HTTP 请求元数据。

#### Token 影响

模型输入 token 为零。

#### KV Cache 影响

无；模型可见请求前缀保持不变。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **崩溃窗口重复**——2xx 后、接受水位持久化前进程终止，会在恢复时触发保守重放。
- **缺少存活会话就没有字段**——直接调用或陈旧会话调用没有可供快照的规范日志；显式缺失语义仍暂缓处理。
- **首个请求可能缺少执行事实**——共享 OTel 探测尚未完成时，首个符合条件的请求可能省略 shell 版本与已选沙箱运行器；后续请求复用已完成的缓存。
- **超限事件会让上传停住**——字段单独就超过 `maxBytes` 的事件不会发送，后续事件也排在它后面，直到上限调高；根本无法序列化的事件会一直阻塞上传。
- **提供方拒绝会让请求失败**——提供方因该字段拒绝请求时，模型请求失败，游标保持不变，而非截断日志。
- **进程外 subagent 不携带 subagent 标头**——`dsh-subagent-dsh-sdk` 子级在独立进程中运行一个不带 `origin: subagent` 的新会话，因此其请求不发送这两个标头。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
