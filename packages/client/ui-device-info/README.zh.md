---
description: "无需已认证连接，即可同步读取可用的浏览器设备信息。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-device-info

[English](README.md) | 中文

## 概述

登录前后都可以读取浏览器、操作系统和设备类别信息。客户端按需读取当前页面的 User-Agent 和浏览器特征。请求解析器读取一次浏览器请求的标头。两者均同步返回，由调用方决定是否保存或传输结果。

## 目录

- [尽力采集](#best-effort-collection)
- [采集信息](#collect-information)
- [使用插件](#use-the-plugin)
- [解读结果](#interpret-results)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)

<a id="best-effort-collection"></a>
## 尽力采集

本地 User-Agent 规则按各来源提供的字段解析信息。浏览器端还检查浏览器特征，以识别使用桌面 Mac User-Agent 的 iPad。每个字段有值或记录在 `missing` 中。

<a id="collect-information"></a>
## 采集信息

独立入口无需 Cordis 上下文。在浏览器中从 `@deepseek-ai/dsh-client-ui-device-info/browser` 导入 `getClientInfo`。公共结果类型由 `@deepseek-ai/dsh-client-ui-device-info/types` 导出。

```ts
import { getClientInfo } from '@deepseek-ai/dsh-client-ui-device-info/browser'

const description = getClientInfo()
```

`/browser` 入口也导出 `readBrowserRequestInfo(headers)`，从 HTTP 请求的 User-Agent 和 Client Hints 同步读取设备信息。它接受 Fetch `Headers` 或使用小写字段名的 Node 请求标头。需要请求更详细的提示时，将 `BROWSER_DEVICE_HINTS` 用作响应的 `Accept-CH` 值。结果可能包含 User-Agent 中的 Chrome OS 构建号，并标明各字段来自浏览器主动提供的信息还是推断结果。

<a id="use-the-plugin"></a>
## 使用插件

包根入口为 Cordis Loader 注册客户端插件。`/client` 入口通过 `DeviceInfoService` 接口提供 `ctx.deviceInfo.getClientInfo()`。每次调用都同步读取当前页面。

此插件为可选插件，未在默认配置档中挂载。消费方决定采集时机及结果的传输或展示方式。

<a id="interpret-results"></a>
## 解读结果

每份结果都带有 `source: 'browser'`，用 `missing` 记录缺失字段，用 `evidence` 标明各字段的来源。浏览器端来源为 `user-agent` 或 `browser-feature`。请求标头的来源为 `client-hints` 或 `user-agent`。请求中的 Client Hints 补充 User-Agent，也可覆盖其中的平台信息。两者的平台一致时才采用 User-Agent 中的硬件和系统版本信息。两类结果均不返回原始 User-Agent。

`browserName` 和 `browserVersion` 描述同一个已识别浏览器。`formFactor` 表示设备类别。`model` 会省略通用设备名称和精简 User-Agent 中的占位值。请求结果的 `platformVersion` 保留原始 Client Hint，在 Windows 上表示 API 版本。请求结果也保留浏览器报告的两个品牌列表和 `mobile` 标志，品牌列表可能含有虚构条目。

请求中的平台版本提示含义见[平台版本规范](https://wicg.github.io/ua-client-hints/#sec-ch-ua-platform-version)。

<a id="model-experience"></a>
## 模型体验

### 设备描述

#### 模型可见内容

`ctx.deviceInfo.getClientInfo()` 向调用方返回描述，不添加模型消息、工具或提示词字段。消费方负责决定是否将该描述用于模型请求。

#### Token 影响

采集不会向模型请求添加 token。

#### KV Cache 影响

采集不会修改模型请求前缀或缓存键。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- 浏览器信息披露是可选的，可能被精简或伪造。有限的回退规则不覆盖所有浏览器或设备，也无法恢复现有信号不能区分的确切硬件型号或操作系统版本。
- 采集不查询 Host 机器的硬件或操作系统，也不返回序列号或稳定设备标识。
- 采集到的描述不验证远端设备身份。认证、设备关联和持久化由消费方负责。

### 开发备注

[类型模块](src/types.ts)定义浏览器结果字段和缺失原因。[浏览器采集](src/browser.ts)和[User-Agent 规则](src/browser-ua.ts)负责解释这些字段。
