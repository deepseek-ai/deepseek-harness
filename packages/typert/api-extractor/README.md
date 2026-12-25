---
description: "Extract source evidence for the private API map without loading the analyzed checkout's code."
kind: "package-library"
---

# API Extractor

English | [中文](README.zh.md)

## Summary

API Extractor builds the private API map's evidence from Typert's Host and Client analysis. It selects API declarations and callers, records framework operations and exports the generator's Remote associations. It does not create a TypeScript Program or execute the analyzed checkout.

## Table of Contents

- [Use this package](#use-this-package)
- [Dev Note](#dev-note)
- [Known Limitations and Deferred Work](#known-limitations)

<a id="use-this-package"></a>
## Use this package

Run `pnpm exec tsx scripts/export-api-evidence.ts --root <checkout> --out <directory> --format preview` from the repository. The extractor analyzes the whole workspace and writes one graph per face, the official profile recipe and a manifest with file digests. The manifest records `source.commit` and `source.dirty`; single-file JSON records `commit` and `dirty`. Supply `--commit <HEAD>` for an exact commit export: Git HEAD must match and tracked or untracked working-tree changes are rejected before writing. Without `--commit`, local working-tree exports remain available and mark their uncommitted changes as dirty. Ignored files do not make the checkout dirty. Filter by package after extraction. A recipe error marks the assembly unavailable without discarding the graphs.

<a id="dev-note"></a>
## Dev Note

This ordinary npm tooling library exposes `extractApiEvidence`, `PreviewSnapshot` and `readOfficialAssembly` from its compiled root entry, with source passthrough for workspace tools. It does not register a Cordis plugin. Its [schema 8 declarations](src/source-evidence.ts) use `surfaceVersion: 1` for written signatures, JSDoc and same-face type references. The scanner distinguishes type and value roles of one symbol, merges overloads and augmentations within a Program, and never equates symbols across Programs by name.

Each `signatureLinks` entry maps a type name in `signature` to a same-face `typeRefs` declaration. Offsets count UTF-16 code units from the start of the printed signature, with an exclusive end. Repeated references keep separate ranges. A local import name links to the original declaration. Older exports without ranges do not support inline navigation.

Enum signatures include the member names and the constant values the checker resolves, including implicit numbers. The extractor never runs an initializer. It keeps unresolved expressions as written or uses `<computed>` for an embedded function or class body. A computed `unique symbol` key uses the referenced symbol's declaring file and scope for comparison, not the checker's temporary number.

The [Host](src/api-export/host.ts) and [Client](src/api-export/client.ts) entries mark each graph's API declarations. The [graph selection](src/api-graph.ts) retains public API members without callers and follows source targets, compiler candidates and signature origins to collect their dependencies. It does not exclude a scanned branch or function body because runtime execution is unproven. A face without a marked entry retains the unfiltered scan. `remotes.mapProxies()` supplies each Client proxy with its Host invocation and available handler.

`analyzeSources(apiProjection)` asks the [Generator](../generator/README.md) to expand nested properties and getters for services and direct members for other domains. Parameters, return types and type arguments alone never make a type an entry. The [projection](src/source-facts.ts) matches framework methods by the member actually called. A callback typed as `Context['emit']` does not establish an event emission.

Service reads depend on the service access, not on a unique method name or signature. Both `ctx.logger[level]()` and `const { logger } = ctx; logger[level]()` read `logger` even when the method is unknown. A known service read remains alongside a framework operation, including slot registration and Remote event listening. The Context's `fiber` and `invocation` are direct framework properties, not services. When the service key itself is ambiguous, the extractor does not pick one.

Object-form `inject` values are intercept configuration; every declared key is required, including keys whose value is `false`. Optional marks come from `ctx.get()` and optional service access, not inject configuration values.

The Client entry marks both `SlotCore.register` and `SlotRegistry.register`. These members share a signature, but other values borrowing it do not register slots. Factory registration and rendering use the explicitly marked callable signatures, not callbacks nested in their parameters.

With `callVersion: 1`, `target` identifies a compiler-resolved source callee and `signatureTarget` identifies a distinct signature origin, not another invocation. Both can establish source/type dependencies without proving a runtime implementation call. Callable property initializer references remain available, and properties of the same function type keep separate identities. A mapped callable points to its owner rather than claiming a written declaration. A type query such as `typeof createStore` records a reference, not a call.

For each retained type, `typeUses` lists explicit source positions in that Program's workspace code, including ordinary functions outside the call graph. Imports, exports, type annotations, heritage, type queries, value references and resolved JSDoc links are distinct. These positions exclude generated declarations, tests, external dependencies and implicit types inferred from expressions. They do not add call edges.

<a id="known-limitations"></a>
## Known Limitations and Deferred Work

- Caller paths include inherited members from all parts of a merged type and the signatures of callable API properties. A shared signature identifies a type, not a particular runtime instance. Computed or external targets may remain unknown. Internal branches that do not lead to another marked operation are not a complete implementation trace.
- The graph is type-based source evidence, not executable control flow. Assignments, conditional choices, callbacks and factory results do not remove a relationship that the compiler can resolve; the extractor does not determine runtime object identity or execution counts.
- API Map is an informational extraction, not a workspace type-check or source-import stability gate. Unmapped workspace entry points may remain unresolved; disk build declarations are not exported as source declarations or call targets. Such dependencies can still affect the checker's types. Consumers requiring strict source imports use the Generator's `rejectBuildOutputs` option.
- Computed keys can override earlier fields in registration or injection option literals, but the analysis does not account for that overwrite. Exported slot and dependency keys from such objects can be false definite values and require manual verification.
- Containers describe lexical source ownership. Written constructions and inheritance remain structural relationships; fields and callback bodies do not imply synthetic constructor execution edges.
- Signature references can reach imported workspace types in the same Program without scanning their implementation bodies. Calls on the built-in Context services are identified by their declarations; a reflection call may both read a service and provide another key.
- A Remote mount can name a generated contribution imported directly, listed in a literal loop or forwarded through one parameter of a directly called function declaration. Const function helpers and other forwarding forms do not establish a contribution file. A unique key remapping of the marked namespace map inherited by Context supplies candidate service names, not evidence of runtime activation. An ambiguous or unsupported mapping supplies no rule.
- Only explicit groups retain child entries in configuration arrays. Other configuration values are opaque. The recipe rejects file-based plugins and array overrides without an explicit group status.
- The recipe does not evaluate conditions, discover runtime providers, predict arbitrary values, or include environment and home patches. It includes shipped profile templates, not the separately derived Desktop profile or preset-internal configuration.
