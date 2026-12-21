# Agent Note: Apply the deletion rule to archived notes

Status: implemented

English | [中文](2026-12-13-reviewed-archive-deletions.zh.md)

## Problem

The [archive policy](2026-07-26-frozen-agent-note-archive.md) required permanent retention. An accidental archive could therefore exempt a small UI adjustment or a purely mechanical change from the deletion rule.

## Decision

Reviewers apply the [same criteria](../../README.md) to the whole note before and after archival. The PR explains each deletion. The verifier requires the three files and their seals to disappear together and rejects moving unchanged content to a new path.

## Alternatives considered

**Keep every archived note.** This makes retention depend on when the note was classified.

**Treat missing files as intentional deletions.** An accidental loss could then pass verification with unchanged seals.

## Consequences

Maintainers can correct a classification without editing the surviving snapshots. Reviewers must judge the content. A historical link to a deleted note may stop working.
