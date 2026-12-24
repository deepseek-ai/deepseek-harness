# Agent Note: Compile with TypeScript 7 by default, and with TypeScript 6 only on request

Status: implemented

English | [中文](2026-12-24-typescript-7-by-default.zh.md)

## Problem

The [compiler selection](2026-11-28-typescript-7-native-compiler.md) kept TypeScript 6 as the default because both native compilers were prereleases. `typescript@7.1.2` and tsrs 7.1.0, which reproduces it, are stable releases.

## Decision

Without configuration a CI machine (`CI=true`) compiles with the official TypeScript 7 compiler and any other machine with tsrs. Their output is identical.

`DSH_LEGACY_TYPESCRIPT_COMPILER=1` selects TypeScript 6 on any machine and replaces the experimental switch. Every workflow passes the repository variable of the same name, so setting it returns all of CI to TypeScript 6 without a commit. The second type check of a pull request takes the other TypeScript major from the implementation table and therefore uses TypeScript 6.

With the official compiler, the Host aggregate check needs more memory than a standard GitHub-hosted runner has. Jobs that need the check run on a larger runner; jobs that need only build output build artifacts only.

## Alternatives considered

**Turn the experimental switch on in CI and keep the default.** Rejected. Local and CI builds would use different TypeScript majors until every developer opted in.

**Limit the compiler's memory with `GOGC` or `GOMEMLIMIT`.** Rejected. Both cost time and have to be tuned again as the repository grows.

## Consequences

The text of released `lib/types` files changes; diagnostics and file names do not. A machine that builds without `CI=true` compiles with tsrs. On a mount that delivers no file events, `dev:web` needs the legacy switch to keep updating `lib/types`.
