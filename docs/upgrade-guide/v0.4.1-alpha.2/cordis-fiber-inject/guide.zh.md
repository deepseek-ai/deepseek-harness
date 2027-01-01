---
kind: upgrade-guide
description: "写入 fiber.inject 的插件须改用 fiber.setInject() 替换服务依赖。"
---

# 使用 `fiber.setInject()` 替换依赖

[English](guide.md) | 中文

## 变更

在 `@deepseek-ai/cordis` 中，`fiber.inject` 现在是只读访问器。在严格模式下对它赋值会抛出 `TypeError`。首次 `internal/plugin` 通知结束后，原地修改返回的对象不再更新服务订阅。即使新增的依赖已可用，插件也可能仍在等待。只读取 `fiber.inject` 或使用静态依赖声明的插件无需修改。

## 迁移

1. 将 `fiber.inject = next` 替换为 `fiber.setInject(next)`，传入完整的依赖声明。例如，将 `fiber.inject.foo = null` 改为 `fiber.setInject({ ...fiber.inject, foo: null })`。要移除服务，请在新声明中省略对应的键。
2. 在组件自身的启动或清理流程之外调用 `await fiber.settle()` 查看结果。确认缺失的服务出现在等待状态快照的 `inject` 列表中，然后提供该服务，验证 fiber 能进入激活状态。
