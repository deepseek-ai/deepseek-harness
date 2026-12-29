---
description: "Computer-use capability packages for selecting and registering one desktop provider."
kind: "package-group"
---

# packages/computer-use

English | [中文](README.zh.md)

## Summary

DSH Computer Use observes and operates applications on macOS and Windows. Its shared registry allows one desktop provider per composition.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Choose one provider and mount the shared registration service.

| Package | Role | ctx key |
|---|---|---|
| [`computer-use`](computer-use/README.md) | Exclusive named provider registration | `ctx.computerUse` |
| [CUA](cua/README.md) | Application/window objects, authorized execution, and permission controls. | `ctx.cuaAccess` |
| [`tool-cua`](tool-cua/README.md) | Computer use tools, guidance and skill for one preset | `ctx.cuaTools` |
| [macOS CUA](cua-macos/README.md) | Swift native execution and platform preparation. | `ctx.computerUse` |
| [Windows CUA](cua-windows/README.md) | Native application and window operations through Windows UI Automation. | `ctx.computerUse` |
| [`cua-mcp`](cua-mcp/README.md) | Computer Use as an MCP stdio server for external agent harnesses, served by the `cua-mcp` profile | — |
| [`app-cast`](app-cast/README.md) | Preview the windows operated by a Session in Desktop | — |
| [`cua-animations`](cua-animations/README.md) | Draw a border and pointer on the windows that Computer Use operates | — |

<a id="related-documentation"></a>
## Related documentation

- [Computer use](../../docs/subsystems/computer-use.md) — capability ownership and provider choices.
- [Computer Use](cua/README.md) — enable native CUA and access its permission controls.
- [Experimental packages](../experimental/README.md) — third-party Cua Driver adapters.

<a id="dev-note"></a>
## Dev Note

None.
