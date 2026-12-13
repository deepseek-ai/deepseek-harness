# Agent Note: 声明路由上的 Anthropic 对话更新

Status: implemented
Archived: 2026-12-13

[English](2026-12-08-anthropic-conversation-updates-on-declared-routes.md) | 中文

## Problem

只有模型带有 `supportsMidConvoSystemMessages` 和 `supportsMidConvoToolChanges` 时，pi-ai 路由才[在历史中发送工具变化](2026-09-20-dynamic-tool-updates.zh.md)。pi-ai 的已安装目录为其具名提供商的 Claude 模型设置这两个字段。手写的 `anthropic-messages` 路由没有目录条目，晚于已安装目录发布的模型在任何路由上都没有条目：dsh 0.2.2-rc.5 携带的 pi-ai 1.3.0 没有收录 `claude-fable-5-2`。没有这两个字段的模型在每次请求的 `tools` 中发送当前工具。

skill 在工具轮次中添加工具时，该列表发生变化，而未结束的 assistant 消息保留已签名的 thinking，这是[手动思考的要求](../../../../packages/llm/llm-pi-ai/README.zh.md#known-limitations-and-deferred-work)。把 thinking 签名绑定到请求前缀的端点随后拒绝该轮次的每个请求，原因是 `tools` 列表与生成该 thinking 块时的列表不同。

## Decision

`anthropic-messages` 的 compat 门禁在路由或模型上开放 `supportsMidConvoSystemMessages` 和 `supportsMidConvoToolChanges`。`conversationUpdates` 从物化后的模型读取它们，因此同时声明两者的路由保持 `tools` 列表不变，并把每次变化作为 `tool_addition` 或 `tool_removal` 块发送。网关不转发这些请求形式的目录路由，把字段设为 `false` 以覆盖目录值。目录设置的其他 Anthropic 字段保持扣留，这两个名称在其他协议上也保持扣留。

compat 门禁扣留已安装目录为具名厂商设置的字段。这两个字段不属于该类，原因有两条。历史中的 `system` 消息、这两种块以及 `inline-tools-2026-09-15` beta 能否到达模型，由模型前面的网关决定，私有 URL 不透露这一点。已安装目录无法描述晚于它发布的模型。

## Alternatives considered

**保持两个字段扣留，以目录提供商作为路由名。** 已安装目录未收录的模型在该路由上同样继承不到任何值，使用自有 provider id 的网关也没有目录路由。

**从同名模型的目录条目复制能力。** 模型接受某种请求形式，不说明网关会转发它。推断错误会让工具变化之后的每个请求失败，pi-ai 也没有这种推断。

**只调整回放的 thinking。** 手动思考要求工具轮次中未结束的 assistant 消息保留其 thinking 块。自适应思考会省略该块并丢失这段推理。两种情况下，变化后的 `tools` 列表都会终止缓存前缀的复用。

**同时开放 Chat Completions 和 Responses 协议的工具更新字段。** 这些协议上工具列表变化会终止前缀复用，目前没有因此请求失败的报告。每个字段都需要来自接受其请求形式的端点的证据，配置才开放它。

## Consequences

部署方声明的端点能力没有任何校验：不转发所声明请求形式的网关，会在第一次工具变化之后拒绝请求。声明 `supportsMidConvoSystemMessages` 还会把后续系统提示词作为 `system` 消息发送，而不是 `<system-reminder>` 用户消息，并选择历史内提示词更新。该名称在一个协议上开放、在三个协议上扣留，因此其他协议的路由设置它时，会被告知该开关存在于 `anthropic-messages`。

`compat-upgrade.spec.ts` 钉住接受和拒绝这两个字段的协议。`prefix-binding.spec.ts` 在声明与未声明的手写路由上，通过 pi-ai 的序列化器发送一个中途添加工具的手动思考工具轮次。`conversation-updates.spec.ts` 通过一条把 `supportsMidConvoToolChanges` 设为 `false` 的目录路由发送工具移除。使用 `claude-fable-5-2` 经由某个网关的 Anthropic API 部署的真实运行，在未声明时复现了拒绝，在声明后完成了该轮次；Azure 托管的部署没有测试。

无论路由是否声明该能力，[运行时上下文记录](../bug-fix/2026-10-11-process-specific-prompt-values-in-runtime-context.zh.md)都把进程相关的值保留在系统提示词之外。
