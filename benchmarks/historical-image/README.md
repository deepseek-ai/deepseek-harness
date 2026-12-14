# Historical image benchmark

English | [中文](README.zh.md)

[historical-image.bench.client.ts](historical-image.bench.client.ts) measures the production Client `Session.readAttachment()` turning the Host's base64 text into image bytes, which the Web GUI does for each image in history when a user opens a Session. A compiled private adapter constructs `Session` with a Remote stub that answers only `session.attachment`. The payload is xorshift32 bytes from a fixed seed, encoded as the Host encodes stored images. One plain-Node worker per size runs two warm-up samples and nine measured samples, each with a fresh Session and payload string. The budget applies to the minimum, because a slower decoder slows every sample while scheduler delay on a shared runner slows only some; the log reports every sample, the minimum and median, the decoder the runtime offers, and peak RSS, and the report records the minimum with its process CPU time.

`base64ToBytes` uses `Uint8Array.fromBase64` where the runtime provides it and `atob` with an indexed loop otherwise; Node 24 in CI has no `fromBase64`. The reference expectations, 4 ms for 1 MiB and 12 ms for 4 MiB, describe the `atob` path; the shared 2× CI time scale and 1.25× headroom give 10 and 30 ms. A decoder that maps every `atob` character through `Uint8Array.from` fails both budgets.

Build with `pnpm run build:bench`, then run `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/historical-image`. The interval excludes transport, the Host read, the Blob URL, and image decoding and paint in the browser. The [archived historical image decoding note](../../.agents/notes/archived/testing/2026-12-01-historical-image-base64-decoding.md) records calibration and alternatives.
