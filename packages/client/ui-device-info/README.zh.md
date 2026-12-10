---
description: "无需已认证连接，即可同步读取可用的浏览器设备信息。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-device-info

[English](README.md) | 中文

## 概述

登录前后都可以读取浏览器、操作系统和设备类别信息。客户端按需读取当前页面的 User-Agent 和浏览器特征。调用方决定如何使用或保存结果。

## 目录

- [尽力采集](#best-effort-collection)
- [使用插件](#use-the-plugin)
- [解读结果](#interpret-results)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)

<a id="best-effort-collection"></a>
## 尽力采集

User-Agent 规则解析页面能获取的字段。浏览器特征有助于识别使用桌面 Mac User-Agent 的 iPad。每个字段有值或记录在 `missing` 中。

<a id="use-the-plugin"></a>
## 使用插件

包根入口为 Cordis Loader 注册客户端插件。`/client` 入口提供 `ctx.deviceInfo.getClientInfo()`，同步读取当前页面。通过 `@deepseek-ai/dsh-client-ui-device-info/types` 导入 `DeviceInfoService` 接口和结果类型。

默认 Web 应用同时挂载此插件和 [Device Hub](../../host/device-hub/README.zh.md#register-devices)。Device Hub 在浏览器登录后采集信息，补充设备目录中的展示字段。其他调用方可以自行决定何时读取、传输或展示结果。

<a id="interpret-results"></a>
## 解读结果

每份结果都带有 `source: 'browser'`，用 `missing` 记录缺失字段，用 `evidence` 标明各字段的来源。来源为 `user-agent` 或 `browser-feature`。

`browserName` 和 `browserVersion` 描述同一个已识别浏览器。`formFactor` 表示设备类别。`model` 会省略通用设备名称和精简 User-Agent 中的占位值。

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

[类型模块](src/types.ts)定义浏览器结果和缺失字段。[浏览器采集](src/browser.ts)负责读取当前页面。[Device Hub](../../host/device-hub/README.zh.md)说明登录设备目录使用的 HTTP 请求字段。
