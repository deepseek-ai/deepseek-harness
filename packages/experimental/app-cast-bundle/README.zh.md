---
description: "组合应用投屏、原生 CUA 与 Desktop 帧转发。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-app-cast-bundle

[English](README.md) | 中文

## 概述

这个可选的 Desktop 实验组合通过 CUA 和 GPU 帧转发自动预览本轮访问的应用窗口。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

[补丁](cordis.patch.yml) 用于 Desktop 开发 profile 的组合。原生 helper 和 Desktop 共享纹理模块必须为运行平台构建。[应用投屏](../app-cast/README.zh.md)说明预览控件、配置和采集生命周期。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

补丁使用现有 CUA 行标识和一个共享帧转发行。macOS 和 Windows provider 按平台选择。应用投屏插件使用 provider 的已授权窗口目标，不改变模型截图尺寸。

</details>

<a id="model-experience"></a>
## 模型体验

### 应用操作

#### 模型看到什么

[CUA 组合](../cua-bundle/README.zh.md#model-experience)提供应用操作。预览不添加工具或图像；`cua_run_code` 仍为应用操作工具。

#### Token 影响

CUA 工具和显式截图保持原有 token 开销。预览帧不增加开销。

#### KV Cache 影响

预览更新不修改请求缓存前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 此开发实验尚无通过验收的打包发布版本。Windows 采集需要在 Windows 硬件上验证。

<a id="dev-note"></a>
### 开发备注

安装与资源验收待完成。
