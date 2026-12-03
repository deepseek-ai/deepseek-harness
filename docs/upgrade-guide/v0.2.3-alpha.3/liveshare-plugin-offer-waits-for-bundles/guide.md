---
kind: upgrade-guide
description: "LiveShare offers share viewers no plugin method until the plugin manager reports its bundles, and never offers a component of a core profile bundle."
---

# LiveShare plugin methods wait for the plugin manager's bundle list

English | [中文](guide.zh.md)

## Change

In 0.2.3-alpha.3, the LiveShare owner host read the plugin manager's bundle list once, at mount, and only when the plugin manager was already running. On a Host where it was not, every registered plugin method except the excluded core namespaces was offered to share viewers, including methods of components that the core profile bundles mount, and the share dialog listed each such method under its namespace. The host now reads the bundle list whenever a plugin manager is available, offers no plugin method until the list arrives, and never offers a component of a core profile bundle.

Affected: owners of a share whose installed-plugin switch is `all` or `custom`. Viewers lose methods of core components, and a stored per-plugin selection whose row was a namespace that now belongs to a feature bundle exposes nothing. A Host without a plugin manager, or whose plugin manager cannot list its bundles, offers no plugin method; the owner log then states the reason.

## Migration

1. Open the Share dialog for each share that exposes plugin methods, review the rows under the installed-plugin switch, and save the selection again: rows now name feature bundles, and core components are absent.
2. If the dialog shows no plugin rows, enable the plugin manager in the profile, or check the owner log for `[liveshare] the plugin manager could not list its bundles`.
3. Confirm from the viewer page that the plugin panels you selected load, and that the share's other methods are refused.
