# Agent Note: Independent task models with one auxiliary default

Status: implemented

English | [中文](2026-12-20-auxiliary-models.zh.md)

## Problem

Users can share a cheaper model across repeated background requests. Changing that choice must leave the model that authorizes tool calls alone unless the user opts in.

## Decision

Each caller declares its own stable task name and whether to use the conversation or the shared auxiliary model by default. The [service](../../../../packages/llm/auxiliary-model/README.md) stores overrides by task name. The two title strategies share one name so switching strategy preserves the user's choice. Auto review follows the conversation because it can authorize Full access. An adapter error stops the operation because switching accounts can change who gets the input and who pays.

A Cordis patch replaces a whole row’s configuration. Following [B.2](../../../../docs/core-guidelines/backend.md#b2), each task has an independent preference row so a bundle changing translation cannot erase another bundle’s title settings. The base bundle owns the four built-in preference rows. The caller declares its task only while active.

Automatic prefers the signed-in account’s Flash, then API-key Flash, so routine tasks can use an available low-cost model while Auto review keeps the conversation model. This order selects a model from the catalog. [DeepSeek request authentication](2026-11-10-deepseek-request-authentication.md) still controls credentials for the selected route. A failed remote listing can leave a cached or bundled model available.

## Alternatives considered

**User-defined model references** allow several groups of shared settings. They also require rules for cycles, deletion, missing targets and disabling plugins. One shared default plus direct overrides covers the current callers.

**Separate settings for each plugin instance** support different policies for identical tasks, but changing title strategies would then require configuring the same preference twice.

## Consequences

Profiles store the shared default and task overrides in `cordis.patch.yml`. Disabling a plugin preserves its saved overrides. Task names must remain stable. Automatic selection can route Timeline history to a provider other than the conversation provider. Users who require a fixed destination can pin a model.
