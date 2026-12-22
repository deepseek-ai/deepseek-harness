---
description: "从插件页面启用已展示思考内容的机器翻译。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-cot-translation-bundle

[English](README.md) | 中文

## 概述

将展开的思考内容翻译为界面语言或其他指定语言。在 Web 或 Desktop 的插件页面启用**思考过程机器翻译**；发布的 profile 默认禁用该功能。默认翻译服务为 Bing，也可在 Bundle 设置中选择 Google 或「所选模型」。原始思考内容始终可访问，Session 与模型输入中的原文保持不变。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在**插件**中启用**思考过程机器翻译**。在该插件的**设置**页签中选择翻译服务和目标语言。使用 `auto` 跟随界面语言，或填写 `zh`、`en` 或 `ja` 等语言代码。翻译服务和语言一起保存。

展开思考行以开始翻译。内容区翻译完整段落和流式长段落中达到请求长度的前缀，并保留未完成的末尾片段。翻译工具栏内的“查看原文”将展开的正文切回源文本，“查看译文”切回译文。翻译失败时保留原文，并提供重试。禁用 Bundle 会移除控件并取消待处理请求。成功译文仍保存在 Session 中，相同请求在重新展开、页面重新加载或 Host 重启后会复用已有结果。

所选服务接收展开的思考内容，其中可能包含私有代码和对话细节。Google 和 Bing 通过 POST 正文发送原文，无需额外登录或 API key，但匿名端点不保证可用性或免费配额。**所选模型**默认使用共享辅助模型，你可以在 profile 的 `cordis.patch.yml` 中[通过 `auxiliary-model-translation` 单独配置翻译模型](../../llm/auxiliary-model/README.zh.md#use-this-package)。每个未缓存片段发送一次独立请求，可能产生提供方费用。重新打开会复用已保存结果；改变模型、语言、原文或配方可能需要新请求。提供方失败不会自动将文本发送给其他服务。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者细节 — 点击展开</summary>

Bundle 补丁插入 `translator` 和 `cot-translation`，选择 Bing 与界面语言。Translator 负责 Provider 协议、网络限制及统一持久保存的请求与结果；GUI 消费者负责设置、段落调度和当前展示使用的本地缓存。GUI 直接复用已保存结果，新翻译需要现有写入器时等待正常 Session 激活。生成的 Remote contribution 仅在 Bundle 启用期间挂载。翻译包装与 Chat 默认 Body 条目均调用官方思考 Content Factory。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

[文本翻译子系统](../../../docs/subsystems/translation.zh.md) · [Translator 服务](../translator/README.zh.md) · [GUI 消费者](../client-ui-cot-translation/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

间接影响来自可选的独立辅助模型请求，以及缓存未命中时的正常 Session 激活；translator 负责翻译提示词，Session 的 preset 负责启动上下文。

#### KV Cache 效果

翻译记录保留原始思考内容；正常 Session 激活及可选模型查询的缓存影响见 [GUI 消费者](../client-ui-cot-translation/README.zh.md#model-experience)。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 折叠摘要保留原始语言。读者展开思考内容后才开始翻译；译文可能改变 Markdown 或代码格式。原文始终可访问。
- 免登录 Google 和 Bing 浏览器端点可能失败、限制请求或更改响应格式。中国大陆连通性取决于部署的网络与代理配置。成功译文在折叠、移除 Bundle 或重启后仍保留在 Session 中。实验性记录在未来 Session 格式迁移中仅提供尽力保留。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
