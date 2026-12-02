---
kind: upgrade-guide
description: Clients and access policies must use the models Remote namespace for the model catalog and login default.
---

# Update model catalog and default-model calls

English | [中文](guide.zh.md)

## Change

The settings controller publishes the deployment model catalog and default-model initialization under the `models` Remote namespace. This affects custom clients, Host profiles, and access rules that name these operations.

## Migration

1. In custom Host profiles that previously mounted only the Session controller for these calls, mount `@deepseek-ai/dsh-api-settings-controller` with the LLM registry and Agent default-model service.
2. Replace `remote.session.modelCatalog()` with `remote.models.catalog()` and `remote.session.initializeDefaultModel()` with `remote.models.initializeDefaultModel()`. Import catalog types such as `ModelCatalog` and `ModelProviderGroup` from `@deepseek-ai/dsh-api-settings-controller/types`; `@deepseek-ai/dsh-api-remotes/client` no longer exports them.
3. Rename the corresponding actions to `models/catalog` and `models/initializeDefaultModel` on their existing grants. Verify that a reader can list models and only an owner can initialize the default.
4. Replace error-code checks for `session/provider-credentials-unavailable` and `session/provider-models-unavailable` with `models/provider-credentials-unavailable` and `models/provider-models-unavailable`.
