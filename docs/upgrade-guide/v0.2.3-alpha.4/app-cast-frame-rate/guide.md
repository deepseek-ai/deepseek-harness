---
kind: upgrade-guide
description: "The app-cast frameRate default drops from 30 to 15, so live window previews refresh at most half as often."
---

# Live app-cast previews refresh at 15 frames per second by default

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-app-cast` now defaults `frameRate` to `15` instead of `30`. While a CUA window preview is visible, the helper captures and forwards at most 15 frames per second on macOS and Windows alike: macOS sets the stream's minimum frame interval from this value, Windows 11 24H2 and later pace the capture session itself, and earlier Windows versions drop surplus frames in the helper loop. Moving content in every preview therefore updates at most half as often as before, in exchange for lower capture, GPU, and window-compositing cost.

Affected are profiles that compose the application casting bundle without setting `frameRate`: the bundle inserts the `app-cast` row with no `config`. A profile or deployment that already sets `frameRate` keeps its value. Model screenshots and the pixel dimensions of forwarded frames are unaffected.

## Migration

1. To keep the previous cadence, set `frameRate: 30` on the `app-cast` row in the profile's `cordis.patch.yml` (`$DSH_HOME/profiles/<profile>/cordis.patch.yml`):

   ```yaml
   - id: app-cast
     config:
       frameRate: 30
   ```

   The patch replaces that row's whole `config`, so if the profile already sets other `app-cast` fields (`resizeSettleMs`, `maxWindowsPerSession`, `helperTimeoutMs`, `connectTimeoutMs`), copy them into the same block. No change is needed if `frameRate` is already set elsewhere, for example in the profile's `cordis.yml`.
2. Restart the app and cast a window whose content animates. In `dsh --profile <profile> --dump-config`, confirm that the `app-cast` row shows `frameRate: 30`; the preview then updates up to 30 times per second instead of 15. Remove the field to return to the lower-power default.
