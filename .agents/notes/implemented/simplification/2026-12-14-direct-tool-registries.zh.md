# Agent Note: 直接挂载原生和 PTC 工具注册表

Status: implemented

[English](2026-12-14-direct-tool-registries.md) | 中文

## Problem

已弃用的 `@deepseek-ai/dsh-agent-tool-presentation` 插件曾根据 preset 的 `mode` 挂载子注册表。preset loader 只检查选择器唯一的依赖 `tools`。当 PTC 子插件仍在等待 `ptcRuntime` 时，preset 就可能通过检查，让配置为使用 PTC 的 agent（智能体）仍能调用继承的原生工具。

## Decision

直接注册只取代了 [PTC 决策](../feature/2026-06-15-ptc.zh.md)中的 `mode` 设置。该决策关于呈现、组合与结算的规则仍然适用。

要覆盖继承的根注册表，preset 直接指定注册表插件。[preset 注册表](../../../../packages/preset/agent-preset-registry/README.zh.md)检查该配置项的依赖。缺少运行时时，PTC 配置项保持等待状态。宿主提供该服务之前，preset 拒绝激活。之后再激活时仍使用同一份 preset 定义。

[基础组合包](../../../../packages/bundle/base/cordis.patch.yml)默认只启用原生根注册表。同一进程中的不同 preset 可以选择不同的根注册表。[工具服务](../../../../packages/core/tools/README.zh.md#compose-registries)在每个作用域只允许一个根注册表生效。这样既保留了[每个 agent 使用一种调用形式](./2026-10-05-native-or-ptc-presentation.zh.md)的规则，也保留了 [PTC 对 TypeScript 的要求](./2026-11-12-typescript-only-ptc.zh.md)。

## Alternatives considered

**为现有配置保留选择器。** 这样可以省去一次配置修改，但会保留两种选择注册表的方式，缺少运行时时两者的行为不同。

**要求选择器依赖运行时。** 这样原生 preset 也要依赖自己用不到的程序运行时。

**拒绝所有仍在等待依赖的子插件。** preset 中的插件可以通过 `ctx.inject()` 提供可选功能，例如读取图片。如果因缺少附件存储而拒绝整个插件，普通文件也无法读取。加载器只检查声明的配置项。如果自定义插件嵌套挂载 PTC 注册表，缺少运行时时仍可能调用继承的原生工具。

## Consequences

自定义组合必须[替换选择器](../../../../docs/upgrade-guide/v0.3.0-rc.4/tool-registry-selector/guide.zh.md)。原生工具无需程序运行时即可调用。PTC preset 只允许直接调用 `run_code`。语言不受支持时，工具 schema 组装和执行都会失败，且不会开放原生调用。
