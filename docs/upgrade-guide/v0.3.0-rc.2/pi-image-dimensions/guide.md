---
kind: upgrade-guide
description: "Pi-ai request images now default to 2000 pixels for each dimension the model catalog leaves unspecified."
---

# Default image dimensions for pi-ai requests

English | [中文](guide.zh.md)

## Change

When a pi-ai provider has no `requestImageMaxDimension` override, each width or height limit missing from the model catalog now defaults to 2000 pixels. Previously the adapter left that dimension uncapped. This can reduce the resolution of long screenshots sent to custom providers. Stored attachments stay unchanged.

## Migration

1. Keep the default if 2000 pixels is sufficient. For a higher limit, set `requestImageMaxDimension` on the provider in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`. Choose a value the endpoint accepts for both dimensions.
2. Send a long screenshot and check the image dimensions in the request at the gateway. The pixel and byte budgets can reduce the image further.
