---
description: "Recognizes credentials in text by their published formats, in a browser and in Node."
kind: "package-library"
---

# dsh-util-text-secrets

English | [中文](README.zh.md)

## Summary

Use `dsh-util-text-secrets` when a Host or Client package must find credentials in text. `CredentialScanner` finds provider keys and tokens, JSON Web Tokens, private key blocks, and address passwords by their published formats, and reports each as a range with the format that names it. The package uses only JavaScript built-ins, registers nothing, and keeps scanning state only in the `CredentialScanner` a caller creates.

## Table of Contents

- [Use this package](#use-this-package)
- [Recognized formats](#recognized-formats)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

[`dsh-client-ui-secret-mask`](../../client/ui-secret-mask/README.md) owns one `CredentialScanner` per matcher and draws each range it reports masked.

```ts
import { CredentialScanner } from '@deepseek-ai/dsh-util-text-secrets'

declare const text: string

const scanner = new CredentialScanner()
for (let from = 0; scanner.find(text, from); from = scanner.end) {
  console.log(scanner.kind, scanner.privateKey, text.slice(scanner.start, scanner.end))
}
```

`find(text, from)` returns whether a credential starts at or after `from` and records the nearest one in `start`, `end`, `kind`, and `privateKey`; a query that finds nothing leaves those fields as they were. A scanner remembers measurements of the last text it was given, so one instance scanning one text forward costs linear time in total, and one instance serves one caller at a time.

-----

<a id="recognized-formats"></a>
## Recognized formats

`CredentialScanner` reports a range only for a value in one of these formats. `kind` names the format of the range's earliest candidate.

| `kind` | Value | Examples | Reported range |
| --- | --- | --- | --- |
| `prefixed-key` | Model-service and Google API keys | `sk-…` with at least one digit, `AIza…` | The whole key |
| `prefixed-key` | Code-hosting and package-registry tokens | `ghp_…`, `github_pat_…`, `glpat-…`, `npm_…`, `hf_…` | The whole token |
| `prefixed-key` | Cloud access key IDs | `AKIA…`, `ASIA…`, `LTAI…`, `AKID…` | The whole ID |
| `prefixed-key` | Collaboration and payment tokens | `xoxb-…`, `sk_live_…`, `rk_test_…`, `whsec_…` | The whole token |
| `prefixed-key` | JSON Web Tokens | `eyJ….eyJ….…` | All three parts |
| `private-key` | Private key blocks | `-----BEGIN … PRIVATE KEY-----` | Through the first `END` line, or the end of the text |
| `address-password` | Address passwords | `postgres://user:password@host/db` | The password alone, including a token used as one |

Overlapping candidates join the earliest one, so no credential is reported in part. `privateKey` is true for every `private-key` range and for another range that a private key block joined.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The formats are data in [`src/credential-formats.ts`](src/credential-formats.ts): the literal each one begins with and how the run after it is validated. [`src/format-tables.ts`](src/format-tables.ts) derives lookup tables from that list on first use. The scanner allocates nothing. A literal-only alternation finds where a format can begin; where a literal's suffix can begin another literal, the scan resumes at that suffix. Format checks are bounded character comparisons and sticky `[class]*` patterns, which stop at the first character outside the class and leave nothing to backtrack into. Run ends, the next digit, and the next private-key `END` line are memoized per text across queries. At an equal start, the private-key, address-password, and prefixed formats win in that order. When an address's `://` precedes the query offset, the scanner walks back over the user name only if `:`, a password, and `@` follow the offset, so a query from anywhere inside an address finds the same password. [`tests/regex-oracle.ts`](tests/regex-oracle.ts) states the formats as regular expressions, and the equivalence suite compares both on generated text from every query offset.

</details>

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Recognition requires a published format** — a credential without one of the [recognized formats](#recognized-formats) is not reported: a named assignment such as `password=…` or `API_KEY=…`, a password written in a sentence, and a verification code have none.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
