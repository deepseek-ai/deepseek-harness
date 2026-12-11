---
description: "Enable optional Computer Use on macOS and Windows with its permission page."
kind: "package-bundle"
---

# @deepseek-ai/dsh-cua-bundle

English | [中文](README.zh.md)

## Summary

Enable Computer Use from Plugins on macOS and Windows for existing and new sessions. PTC uses the `cua` binding through `run_code`. Other presets receive `cua_run_code`. The bundle ships with DSH switched off and appears in the Experimental plugins list on supported Hosts. Each Host loads its platform's native provider and the shared permission page. Disabled profiles prepare no native components and register neither CUA tools nor their model guidance.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

On macOS or Windows, open **Plugins → More** and switch on **Computer use** in the Experimental plugins list. An enabled bundle also appears in the main plugin list; switching it off returns it to the Experimental plugins list only. Once enabled, the details show usage guidance below the preview and above the settings. On Windows they also explain how to configure the helper.

On macOS, the bundle ships with DSH and updates with it, so enabling it downloads nothing. Published packages contain the signed and notarized helper; users need no compiler. Source Web and development Desktop prepare an ad-hoc helper when enabled. Grant Accessibility and Screen Recording to `DSH Computer Use.app`; Screen Recording also covers the window previews of the **Application cast** row, which is on by default; **Block preview windows** on the permission page stops them. Previews render only in Desktop, and a capture that needs the grant shows the reason with a shortcut to this permission page.

The **Computer Use animations** row, also on by default, draws a border and a virtual pointer on the windows that Computer Use operates; see [`dsh-cua-animations`](../cua-animations/README.md).

For macOS setup and permissions, see the [macOS provider](../cua-macos/README.md). To use your own Windows helper, see how to [build it and set `helperPath`](../cua-windows/README.md#setup). Start Web from the repository root:

```sh
pnpm run build
pnpm dsh web
```

For the source Desktop launcher and its separate development profile, follow [Desktop development](../../../apps/desktop/README.md). Enable Computer Use in each profile that needs it.

The switch saves bundle selection in the profile’s `package.json`. PTC sessions receive the raw `cua` binding; other Agents, with or without a preset, receive `cua_run_code` with an automatically initialized `cua` object and separate persistent state. Enabling through its card or detail page offers setup guidance when system permissions need attention. Native preparation runs when the provider loads and reuses the source-hashed executable when available.

Disabling unloads the provider and withdraws CUA tools from its Agent scopes. Runtime configuration, the new-session default and saved grants remain.

The bundle supports macOS and native Windows DSH Hosts; it does not enable Windows Computer Use from WSL. Native providers are optional dependencies, and each Host loads only its matching provider; shared CUA and Client packages remain in the installation. Other Hosts hide the bundle from default plugin lists and model recommendations and refuse enablement before saving settings. Explicit profile dependencies and saved selections remain visible for management. An already selected bundle is skipped at startup with a diagnostic and remains available for deselection; saved user settings remain. A browser on another operating system can connect to a supported DSH Host.

If preparation fails, the saved selection remains and CUA operations stay unavailable. Refresh or reopen the plugin page to read the component diagnostic, correct its cause, then restart DSH.

Explicit activation runs a read-only permission check, which may start a helper without opening a system dialog. Open the [permission page](../cua/README.md) for system requests, settings navigation and automatic refresh. Tasks ask separately before accessing an application. Saved application decisions use profile-scoped domain storage. Conversation decisions survive turns, connections, DSH restarts and Computer Use disablement without applying to another conversation. Revoke access on the same page.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details</summary>

The bundle patch mounts the native provider and permission UI with `agentPreset: ptc`. Using the exported `cordis.patch.yml` directly as an overlay bypasses bundle admission; its row-level conditions load the macOS provider only on macOS and the Windows provider only on native Windows. Shared entries alone do not provide computer control. Existing Agent scopes register the tools without changing preset documents. The patch sets no `offerSkill` on the provider rows, so the `computer-use` skill stays off until a later configuration layer [turns it on](../cua/README.md#computer-use-skill-switch). [CUA](../cua/README.md) owns registration and disposal.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Computer use](../../../docs/subsystems/computer-use.md)

-----

<a id="model-experience"></a>
## Model Experience

### Computer Use across presets

#### What the model sees

Existing and new PTC sessions receive `cua` through the generated SDK and `run_code`, plus CUA guidance. Other Agents receive `cua_run_code` and the same operation guidance. While the native provider's `offerSkill` is on, the session skill catalog also lists the `computer-use` skill; the field is off by default. Disabling the bundle withdraws these contributions and disposes the dedicated CUA runtime. [CUA](../cua/README.md) and [PTC](../../ptc-runtime/ptc-runtime-node/README.md#persistent-repl) own the interfaces and output semantics.

#### Token effect

CUA activation adds its tool schema and guidance for the selected preset; with the provider's `offerSkill` on, it also adds one skill catalog entry. Disabling removes those contributions; existing PTC execution instructions remain.

#### KV Cache effect

CUA activation and removal change tool schemas and system guidance; subsequent requests use the updated prefix. Adding or removing the `computer-use` entry appends a new skill catalog message at the next step; earlier messages are not rewritten. PTC keeps its top-level `run_code` transport.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Windows x64 Desktop and npm installations include the helper. On Windows ARM64, [set `helperPath` to a matching build](../cua-windows/README.md#setup).
- System permissions require the user’s approval in macOS; enabling the bundle does not grant them.
- PTC execution is shared by the profile and configured independently of the CUA provider's program runtime. A Host without HMR applies saved changes at restart.

<a id="dev-note"></a>
### Dev Note

None.
