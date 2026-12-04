---
description: "定期获取远程配置，提供持久缓存和有界请求。"
kind: "package-reference"
---

# @deepseek-ai/dsh-remote-config

[English](README.md) | 中文

## 概述

跨请求和重启保留最新的有效配置。请求失败时保留上次可用配置；首次启动且无缓存时使用保守默认值。后台获取配置本身不会修改更新渠道或启用插件。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [继续阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用此包

私有 Desktop Host bundle 在插件管理器中隐藏，并默认启用 `remote-config`。可以在 profile patch 中设置 `disabled: true` 停止获取配置。npm CLI 组合不包含此插件。自定义组合需要已配置存储后端的 `storageDomain`。

仅固定配置接口携带身份请求头。`X-Harness-Anonymous-User-Id` 使用 Harness home 的匿名 UUID；账号资料 ID 可用时，`X-Harness-User-Hash` 使用其原始 UTF-8 字符串的 SHA-256 小写十六进制摘要。每次刷新重新读取身份，缺失字段直接省略。

```yaml
- id: remote-config
  disabled: false
  config:
    endpoint: https://harness.deepseek.com/api/v0/config
```

响应采用 YAML，包含 `schema_version: 1`、非空 `revision` 和 `features`。支持的可选配置项为 `recommended_update_channel`（`stable`、`develop`、`nightly`）及 `auto_enable_experimental_plugins`（默认 `false`）。未知字段会被忽略。没有可用配置时不推荐任何渠道。revision 是不透明标识，不用于版本排序。

声明注入 `remoteConfig` 后，使用 `ctx.remoteConfig.get()` 读取不可变快照；读取不产生磁盘或网络 I/O。消费者负责全部产品行为，此包不发送检测事件。

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `refreshIntervalMs` | 1200000 | 请求成功后的等待时间 |
| `retryIntervalsMs` | [120000, 300000, 600000, 1200000, 1800000] | 连续失败的等待时间；重复使用最后一项 |
| `jitterRatio` | 0.1 | 调度间隔的对称抖动比例 |
| `timeoutMs` | 10000 | 完整响应的超时限制 |
| `maxResponseBytes` | 65536 | 解析 YAML 前允许的最大解码字节数 |

重定向、非 200 响应、不支持的 schema 版本和无效字段均视为失败。同一时刻只执行一个请求。关闭时取消请求，并等待进行中的存储操作结束。

<a id="reading-and-subscribing"></a>
### 读取与订阅配置

不同客户端，以及同一客户端在不同时间，取得的配置都可能不同。每次调用 `get()` 都读取当时的不可变快照。建立订阅时立即收到当前快照，之后在首次取得有效配置或已识别的功能值变化时再次收到通知。仅修订号、来源或获取时间变化不会触发通知。刷新失败时保留最近可用的设置。

例如，更新插件可以把推荐渠道传给自己的更新界面。示例中的 `recommendations.setTarget` 由消费者实现；渠道缺失时清除当前推荐。

```typescript
ctx.effect(() => ctx.remoteConfig.subscribe(({ features }) => {
  recommendations.setTarget(features.recommended_update_channel)
}))
```

消费者负责订阅生命周期和用户决定。重启后建立订阅会再次收到当前快照。更新界面可以按目标渠道保存用户的“不再提醒”选择，展示提示前先读取这一决定。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

[控制器](src/controller.ts) 仅在启动时加载缓存，在内存中提供可用配置，并在请求结束后调度下一次请求。[请求适配器](src/request.ts) 在解析前限制完整响应大小。相等性比较覆盖规范化后的受支持字段与 revision，因此相同响应只更新内存中的成功时间。

[存储适配器](src/cache.ts) 使用 `remote_config` domain，本地版本为 1。默认 JSON 后端写入 `$DSH_HOME/storages/remote_config/snapshots/current.json`。缓存中的 endpoint 必须与当前配置完全匹配。缓存没有过期时间。JSON 后端会备份未通过配置校验的记录，并将无法解析的 JSON 或版本不受支持的记录视为缺失。下次成功获取配置时写入新记录。保存失败时仍保留内存中的新配置，并在后续请求成功后重试持久化。

[日志桥接](src/logger.ts) 接收结构化记录，默认转交所属 Cordis logger。记录配置变化、恢复和不同失败；不重复记录相同成功响应或相同失败。不记录响应正文与原始错误。外部 logger 出错时发出一次独立警告。桥接本身不提供日志文件或轮转。

</details>

<a id="further-exploration"></a>
## 继续阅读

- [存储 domain](../../storage/storage-domain/README.zh.md)——类型化数据持久化。
- [应用启动](../app-boot/README.zh.md)——profile patch。
- [Desktop](../../../apps/desktop/README.zh.md)——私有组合。

<a id="model-experience"></a>
## 模型体验

无，因为配置获取不添加模型消息或工具。

#### KV 缓存影响

此包不改变模型请求 token 或可复用前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- 桌面端尚未接入渠道推荐和实验性插件偏好的消费者。
- 缓存只按接口地址匹配。切换账号后，恢复的快照可能来自上一个账号。启用按账号下发配置前，需要将缓存快照和在途响应都绑定到发起请求时的身份。
- 请求持续失败时，缓存可能长期不更新。需要过期机制的应用应在消费配置前定义相应策略。

<a id="dev-note"></a>
### 开发备注

无。
