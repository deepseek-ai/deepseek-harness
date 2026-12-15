# Agent Note: Base64 decoding of historical images and its performance gate

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-historical-image-base64-decoding.zh.md)

## Problem

When a user opens a Session whose history holds an image, the Web GUI reads each image through `Session.readAttachment()` in [api-session-controller](../../../../packages/api/session-controller/README.md). The Host returns the stored bytes as base64 text. Decoding that text with `atob` and `Uint8Array.from(binary, char => char.charCodeAt(0))` calls the mapper once per byte through the string iterator. Issue #9438 measured that decode at 44 ms for a 1 MB image and 178 ms for a 4 MB image in a browser, against 0.15 ms with `Uint8Array.fromBase64`. Copying the bytes again in the historical image cache of [ui-conversation](../../../../packages/client/ui-conversation/README.md) before building the Blob adds one more pass over them.

## Decision

`base64ToBytes` in [dsh-util-crypto](../../../../packages/util/crypto/README.md) uses `Uint8Array.fromBase64` when the runtime provides it, and otherwise `atob` with an indexed loop that fills a preallocated `Uint8Array`. Both accept the same forgiving base64 syntax and throw on invalid input. Unit tests check the `atob` path against `bytesToBase64` round trips and invalid input, and check that `fromBase64` is used when present. A test that compares the two paths byte for byte, including invalid input, runs only where the runtime provides `fromBase64`, so Node 24 skips it. The Client TypeScript library remains ES2024, so a local type guard declares only `fromBase64`. `readAttachment` returns `Uint8Array<ArrayBuffer>`, and the cache passes that view to `Blob` without a copy.

### Performance gate

[benchmarks/historical-image](../../../../benchmarks/historical-image/README.md) runs in the required benchmark lane.

| Item | Content |
|---|---|
| Workload | One 1 MiB and one 4 MiB image of xorshift32 bytes. Each sample advances the seed, so no two samples decode the same string. The worker encodes the bytes with `Buffer.toString('base64')`, as the Host's `session.attachment` handler does. No recorded image or user material |
| Entry point | A compiled worker constructs the production Client `Session` through a private adapter, because the `/client` export declares `Session` only as a type. A Remote stub answers `session.attachment`, the only call `readAttachment` makes |
| Timing | The interval spans `await session.readAttachment(ref)`: the resolved Remote result, decoding, and the result object. Payload generation, encoding, Session construction, and disposal are outside it. Two warm-up samples precede nine measured samples, each with a fresh Session and payload string. Process CPU time covers the same interval. The budget applies to the minimum; the log lists every sample, the minimum and median, and the decoder the runtime offers |
| Memory | Whole-process peak RSS goes to the report through `recordPeakMemory`; no memory budget applies |
| Decoder | `fromBase64` where the runtime provides it; `atob` in Node 24, which CI uses. Budgets describe the `atob` path |
| Excluded | Transport and the Host read, Blob and object-URL creation, and browser image decoding, layout, and paint |

## Calibration

Measurements ran on an Apple M5 Pro with 15 cores under macOS while other work kept the load average at 44–55. Each cell is the minimum and median of nine samples, in milliseconds. Rows marked "gate" come from the Vitest benchmark; the `--no-js-base-64` row and the second mapper minimum come from running the built worker directly. The mapper rows build the worker with that mapper in place of `base64ToBytes` in `readAttachment`. Node 24.23.0 is the CI major version and has no `fromBase64`.

| Decoder | Runtime | 1 MiB | 4 MiB |
|---|---|---:|---:|
| `base64ToBytes`, `fromBase64` (gate) | Node 26.5.0 | 0.32 / 0.37 | 0.62 / 0.95 |
| `base64ToBytes`, `atob` | Node 26.5.0, `--no-js-base-64` | 1.34 / 1.49 | 4.99 / 17.58 |
| `base64ToBytes`, `atob` (gate) | Node 24.23.0 | 1.58 / 2.18 | 5.67 / 7.58 |
| `Uint8Array.from` mapper, minimum | Node 26.5.0 | 56.19 (gate), 43.71 | 420.17 (gate), 611.24 |
| `Uint8Array.from` mapper, minimum | Node 24.23.0 | 45.64 (gate), 178.41 | 346.60 (gate), 682.51 |

The mapper's gate samples spent about 40–60 ms of process CPU time per 1 MiB image and about 180–230 ms per 4 MiB image; wall time under this load ran longer. One `base64ToBytes` run on Node 24 held two 4 MiB samples of 139 and 128 ms with about 6 ms of CPU time each. Scheduler delay of this kind moves the median but not the minimum, so the budget uses the minimum.

The 4 and 12 ms reference expectations are about 2.5× and 2.1× the Node 24 `atob` minima. The margin covers the lower CPU score of the M4 Pro calibration profile (4547, against 6341 for the M5 profile) and variation between Node versions in `atob`. The shared 2× CI scale and 1.25× headroom give 10 and 30 ms. The mapper's gate minima are 4.5× and 11× these budgets, and the budgets are 6.3× and 5.3× the `base64ToBytes` `atob` minima. These measurements calibrate the budget; they are not a hosted CI run.

## Alternatives considered

- **Raise the Client library to ESNext.** Rejected: every Client package would see every ESNext declaration, while Node 24 and older browsers still lack `fromBase64`. A local guard keeps the declaration where the runtime check happens.
- **Always use the indexed loop.** Issue #9438 measured about 1.2 ms per MB for the loop in a browser, against 0.15 ms per 1 MB for `fromBase64`; the loop remains only the fallback.
- **`Buffer.from(text, 'base64')`.** Node only; the Client runs in browsers.
- **Send bytes instead of base64 over the Remote call.** This removes decoding but changes the `session.attachment` wire format, which this decision keeps.
- **Measure through the browser workflow scaffold.** Transport, Host reads, and rendering would surround a decode of a few milliseconds with much larger and more variable costs; the focused worker times the decode alone.
- **One fresh process per sample.** Starting the worker takes hundreds of milliseconds against a 1–6 ms decode, so nine processes per size would add seconds without changing the timed interval. In-process samples already use a fresh Session and payload string.
- **One budget per decoder.** The decoder depends on the runtime, not the source. One reviewed budget per size, calibrated on the slower `atob` path, applies whichever decoder runs and still rejects per-character mapping.

## Consequences

- Decoding calls no per-byte callback: runtimes with `fromBase64` decode natively, and others pay one `atob` and one linear loop.
- The CI gate measures the `atob` path. A regression confined to the `fromBase64` branch would not show on Node 24, but reintroducing per-character mapping fails on both paths.
- The case runs in the serial benchmark phase. Its budgets are 10 and 30 ms, and a sibling's sustained CPU load would slow every sample, which the minimum cannot absorb. It adds about one second.
