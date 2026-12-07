---
description: "无需已认证连接，即可采集可用的浏览器和本机系统信息。"
kind: "package-reference"
---

# @deepseek-ai/dsh-device-info

[English](README.md) | 中文

## 概述

在登录前后采集可用的设备、浏览器和操作系统描述。系统采集读取采集器所在机器的操作系统和硬件信息。浏览器采集使用当前页面可读取的信号。每份结果标明来源，并说明缺失字段的原因。采集按需执行，不保存或传输结果。

## 目录

- [尽力采集](#best-effort-collection)
- [采集信息](#collect-information)
- [使用插件](#use-the-plugin)
- [解读结果](#interpret-results)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)

<a id="best-effort-collection"></a>
## 尽力采集

采集器利用可用的系统和浏览器信号，在信号支持的范围内返回尽可能完整的描述。浏览器信息通过本地规则解释，不使用 User-Agent 解析库、设备型号数据库或远程查询。同一字段的值与 `missing` 条目互斥；一个来源不可用时，仍保留其他来源取得的字段。报告的名称和推断的设备类别保留各自含义，不用于确认物理设备身份。

<a id="collect-information"></a>
## 采集信息

独立入口无需 Cordis 上下文。在浏览器中从 `@deepseek-ai/dsh-device-info/browser` 导入 `collectBrowserInfo`，在 Node 中从 `@deepseek-ai/dsh-device-info/system` 导入 `collectSystemInfo`。公共结果类型由 `@deepseek-ai/dsh-device-info/types` 导出。

```ts
import { collectBrowserInfo } from '@deepseek-ai/dsh-device-info/browser'

const controller = new AbortController()
const description = await collectBrowserInfo(controller.signal)
```

`/browser` 入口也导出 `readBrowserRequestInfo(headers)`，从 HTTP 请求的 User-Agent 和 Client Hints 同步读取设备信息。它接受 Fetch `Headers` 或使用小写字段名的 Node 请求标头。需要请求更详细的提示时，将 `BROWSER_DEVICE_HINTS` 用作响应的 `Accept-CH` 值。结果可能包含 User-Agent 中的 Chrome OS 构建号，并标明各字段来自浏览器主动提供的信息还是推断结果。

```ts
import { collectSystemInfo } from '@deepseek-ai/dsh-device-info/system'

const controller = new AbortController()
const description = await collectSystemInfo({
  timeoutMillis: 5000,
  maxOutputBytes: 16384,
  signal: controller.signal,
})
```

系统查询具有明确的执行时间和输出限制，分别应用于每条命令或每次元数据文件读取。每个限制必须是 1 至 2147483647 的整数；直接调用时，无效限制以 `DEVICE_INFO_INVALID_LIMIT` 拒绝。取消时，系统采集等待已启动的进程和文件流关闭后拒绝请求。浏览器采集在取消时及时拒绝请求，并丢弃迟到的 Client Hints 响应；浏览器 API 本身无法取消。

<a id="use-the-plugin"></a>
## 使用插件

包根入口加载 Host 服务；`/client` 加载浏览器插件。两者都通过公共 `DeviceInfoCollector` 接口提供 `ctx.deviceInfo.collect(signal)`。Host 服务使用 `queryTimeoutMillis`（默认 5000）和 `queryMaxOutputBytes`（默认 16384）限制每次查询。任一插件卸载时都会取消尚未完成的采集，并等待其结束。

此插件为可选插件，未在默认配置档中挂载。消费方决定采集时机及结果的传输或展示方式。服务读取自身执行环境：在远端 Host 上运行的采集器描述的是该 Host，而非连接到它的浏览器。

<a id="interpret-results"></a>
## 解读结果

通过 `source` 缩小 `CollectedDeviceInfo` 联合类型：`system` 描述本机，`browser` 描述页面所在环境。两者都包含 `missing` 映射，以固定原因说明不可用字段。每个可用的浏览器字段还有一个 `evidence` 条目：`client-hints`、`user-agent` 或 `browser-feature`。

### 系统结果

系统结果区分内核版本、操作系统产品版本、原生架构和进程架构。硬件 `model` 是系统报告的产品编号或名称；`modelName` 是另行报告的友好名称。`cpuModel` 字段描述处理器。空值和可识别的 OEM 占位值会被省略。

| 平台 | 硬件描述来源 |
|---|---|
| macOS | `sysctl hw.model` 提供 `model`，未取得时使用 `system_profiler SPHardwareDataType`。后者还提供 `modelName`。`manufacturer` 不受支持。 |
| Windows | `Win32_ComputerSystem` 的 CIM 属性提供 `manufacturer` 和 `model`。`modelName` 不受支持。 |
| Linux | `/sys/class/dmi/id` 下的 DMI 文件 `sys_vendor` 和 `product_name` 提供 `manufacturer` 和 `model`。未取得型号时尝试 `/proc/device-tree/model`，保留其文本，不从中拆出厂商。`modelName` 不受支持。 |

macOS 操作系统产品字段来自 `sw_vers`；Windows 字段来自注册表。原生架构和物理核心数使用 macOS `sysctl` 或 Windows CIM。其他 Node 平台提供可用的 Node OS 字段，并将这些查询标为不支持。macOS 未返回原生架构查询值时，`architecture` 保持缺失；采集不会根据进程架构推断它。

### 浏览器结果

优先采用 Client Hints。有限的 User-Agent 匹配补充缺失的浏览器、操作系统和 Android 型号信息；硬件和操作系统详情仅在平台一致时采用。浏览器特征用于区分报告桌面 Mac User-Agent 的 iPad。原始 User-Agent 仅在本地使用，不会返回。Client Hints 不受支持或被拒绝时仍可使用这些回退；回退补齐的字段通过 `evidence` 标明来源。

`browserName` 和 `browserVersion` 描述同一个已识别浏览器；`formFactor` 描述设备类别，而非型号。`model` 会省略泛化设备名和可识别的精简 UA 占位值。`osVersion` 按来源可提供的精度解释受支持的版本信号，`platformVersion` 则保留原始 Client Hint。尤其是 Windows 平台提示，其含义是 API 契约版本，而非 Windows 发行版本。低熵 `mobile` 标志和两个品牌列表保持报告时的原值；品牌列表可能含有虚构的 GREASE 条目，因此第一项并不代表首选浏览器名称。

浏览器定义的字段含义见 [Client Hints API](https://developer.mozilla.org/en-US/docs/Web/API/NavigatorUAData/getHighEntropyValues) 和[平台版本规范](https://wicg.github.io/ua-client-hints/#sec-ch-ua-platform-version)。

<a id="model-experience"></a>
## 模型体验

### 设备描述

#### 模型可见内容

`ctx.deviceInfo.collect(signal)` 向调用方返回描述，不添加模型消息、工具或提示词字段。消费方负责决定是否将该描述用于模型请求。

#### Token 影响

采集不会向模型请求添加 token。

#### KV Cache 影响

采集不会修改模型请求前缀或缓存键。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- 浏览器信息披露是可选的，可能被精简或伪造。有限的回退规则不覆盖所有浏览器或设备，也无法恢复现有信号不能区分的确切硬件型号或操作系统版本。
- 硬件名称取决于报告信息的系统，可能不完整，也可能描述的是虚拟机。采集不返回序列号或稳定设备标识。
- 采集到的描述不验证远端设备身份。认证、设备关联和持久化由消费方负责。

### 开发备注

[结果类型](src/result-types.ts)定义各来源的字段和缺失原因。[系统采集](src/system.ts)和[浏览器采集](src/browser.ts)分别解释这些字段。
