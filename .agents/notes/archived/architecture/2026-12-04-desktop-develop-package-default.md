# Agent Note: Default update channel for develop packages

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-04-desktop-develop-package-default.zh.md)

## Problem

Internal testers who install a develop package from a direct link need subsequent releases from the development feed (#9204).

## Decision

With no saved channel, Desktop uses develop for develop packages and stable for other packages. This supersedes the uniform default in [public development updates and opt-in nightly builds](2026-12-01-desktop-public-develop-and-opt-in-nightly.md). Saved public channels take precedence, and nightly still requires valid unlock eligibility.

## Alternatives considered

**Default every package to stable.** Direct-link users would need to switch channels manually to receive the next development update.

## Consequences

Installation and upgrade use the same rule, so replacing the package can change the next feed checked by a user without a saved channel. Saving a public channel keeps subsequent checks on that feed.
