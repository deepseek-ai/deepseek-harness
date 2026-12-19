# Agent Note: Mount native and PTC tool registries directly

Status: implemented

English | [中文](2026-12-14-direct-tool-registries.zh.md)

## Problem

The deprecated `@deepseek-ai/dsh-agent-tool-presentation` plugin translated a preset’s `mode` into a child registry. The preset loader checked the selector’s only dependency, `tools`. It could admit a preset while the PTC child waited for `ptcRuntime`, leaving inherited native tools available to an agent configured for PTC.

## Decision

Direct registration supersedes only the `mode` setting in the [PTC decision](../feature/2026-06-15-ptc.md). Its rules for presentation, composition and settlement still apply.

A preset that overrides its inherited root names the registry plugin directly. The [preset registry](../../../../packages/preset/agent-preset-registry/README.md) checks the dependencies of that row. A PTC row stays pending without its runtime. The preset rejects activation until the host supplies the service. A later activation uses the same preset definition.

The [base bundle](../../../../packages/bundle/base/cordis.patch.yml) enables only the native root by default. Presets can select different roots in one process. The [tools service](../../../../packages/core/tools/README.md#compose-registries) permits one live root per scope. This preserves [one invocation form per agent](./2026-10-05-native-or-ptc-presentation.md) and the [TypeScript requirement for PTC](./2026-11-12-typescript-only-ptc.md).

## Alternatives considered

**Keep the selector for existing configurations.** This saves a one-time edit but preserves two ways to choose a registry with different behavior when a runtime is missing.

**Require the runtime on the selector.** Native presets would then depend on a program runtime they never use.

**Reject every pending child plugin.** A preset row can use `ctx.inject()` for an optional feature such as image reading. Rejecting it when the attachment store is absent would also block ordinary file reads. The loader checks the declared rows. A custom plugin that nests the PTC registry can still leave inherited native tools available while the runtime is missing.

## Consequences

Custom compositions must [replace the selector](../../../../docs/upgrade-guide/v0.3.0-rc.4/tool-registry-selector/guide.md). Native tools remain callable without a program runtime. In a PTC preset, only `run_code` is callable directly. An unsupported language fails during schema assembly and execution without exposing native calls.
