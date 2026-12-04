---
kind: upgrade-guide
description: 客户端和访问策略必须通过 models Remote namespace 读取模型目录和初始化登录后的默认模型。
---

# 更新模型目录与默认模型调用

[English](guide.md) | 中文

## 变更

设置控制器通过 `models` Remote namespace 提供部署级模型目录和默认模型初始化操作。自定义客户端、Host profile 及按操作名称授权的访问规则需要更新。

## 迁移

1. 如果自定义 Host profile 此前只为这两个调用挂载了 Session 控制器，请挂载 `@deepseek-ai/dsh-api-settings-controller` 并提供 LLM 注册表和 Agent 默认模型服务。
2. 将 `remote.session.modelCatalog()` 替换为 `remote.models.catalog()`，将 `remote.session.initializeDefaultModel()` 替换为 `remote.models.initializeDefaultModel()`。从 `@deepseek-ai/dsh-api-settings-controller/types` 导入 `ModelCatalog`、`ModelProviderGroup` 等目录类型；`@deepseek-ai/dsh-api-remotes/client` 不再导出它们。
3. 在原有授权上把对应操作重命名为 `models/catalog` 和 `models/initializeDefaultModel`。验证读者可以列出模型，且只有所有者可以初始化默认模型。
4. 将对 `session/provider-credentials-unavailable` 和 `session/provider-models-unavailable` 的错误码判断改为 `models/provider-credentials-unavailable` 和 `models/provider-models-unavailable`。
