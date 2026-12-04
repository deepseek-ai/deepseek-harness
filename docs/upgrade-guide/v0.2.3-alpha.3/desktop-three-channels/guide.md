---
kind: upgrade-guide
description: "Desktop exposes Development separately from hidden Nightly and limits website installers to Stable builds."
---

# Desktop adds a public Development channel

English | [中文](guide.zh.md)

## Change

General Settings now offers Stable (`stable`) and Development (`develop`) directly. The hidden option is Nightly (`nightly`), intended for daily builds. Previously, the Development label selected `nightly`. An existing valid version-1 unlock remains valid; locked or unversioned legacy `nightly` settings still use Stable. After installation or upgrade, if you have no saved channel, a develop package checks Development and other packages check Stable.

Website publication now accepts only packages built with `source.channel: stable`. Publishing another channel's package to the stable feed does not make that package eligible for the website.

## Migration

1. With no saved channel, follow the package default. To receive Stable updates when General Settings shows Development, switch to Stable there. To receive Development updates when it shows Stable, switch to Development. To select Nightly, click Current version five times and confirm the incompatibility warning. The selector then shows Nightly.
2. For publication automation, use `publish_develop` to publish the Development feed and `rollout_develop` to change its rollout percentage. Prepare that feed before distributing the public selector. Development binaries use the target's `develop/` subdirectory; Nightly retains its existing binary root. Inspect the preparation summary for the selected feed and binary URLs before approval.
3. Build website installers with `DSH_DESKTOP_UPDATE_CHANNEL=stable`. The publication preflight rejects other embedded channels, even if the stable feed is selected.
