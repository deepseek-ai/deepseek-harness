# Agent Note: Side conversations do not nest, so a side family is one flat group

Status: implemented

English | [中文](2026-11-27-flat-side-families.zh.md)

## Problem

A conversation's Session panel lists its side conversations, and archiving a conversation has to find them. With the [source recorded as `parentSession`](2026-11-26-side-conversation-source.md), every consumer that needed "the side conversations of X" scanned the whole Session list or corpus on each change, and nested side conversations — `/side` inside a side conversation — made the relationship a chain: listing the family meant walking sources through other side conversations, and the Host would have needed its own index, loaded from the corpus at start and resolved through cycles, plus a wire field naming each side conversation's main conversation so the Client could group without walking.

## Decision

Side conversations do not nest. The Host refuses a fork with `origin: 'side'` whose source is a side conversation, as it refuses one from a subagent, and the `/side` command reports the refusal before asking. Every side conversation's `parentSession` is therefore the main conversation that lists it, so a side family is one flat group: a main conversation and the rows with `origin: 'side'` whose `parentId` names it. The Client keeps those groups as `SessionListState.sideFamilies`, updated as rows arrive and leave with the identity preserved between membership changes; no wire field, Host index, or corpus scan is needed to list a family. A Host consumer that needs a family keeps the same reverse map from `session/created`.

## Alternatives considered

**Keep nesting and index the chain.** A Host `SideFamilyIndex` resolving each side conversation's main conversation through its sources, a `mainSessionId` list-row field, and a Client table keyed by it. Correct, but every piece exists only to flatten the chain, and nesting had no product need: a side conversation opened in the right Sidebar has no panel that could list its own children, so a nested child was reachable only through the main conversation's panel.

**Scan the list per panel.** Derive each family from the complete `byId` on every list change. The Client list pipeline already rebuilds on every change, but a panel per conversation multiplied that work, and the Host counterparts read the corpus from disk per archive.

## Consequences

- A side conversation created inside another one before this rule is listed by no panel: its source is a side conversation, which has no panel entry.
- A consumer that lists or stops the side conversations of an archived conversation reads one family and never a chain.

## Testing

The Session Controller fork, Client manager, Client service, and `SideFamilyTable` specs cover the refusal, the placeholder joining its source family, membership as rows arrive and leave, and the preserved identity; the side conversation plugin's control spec covers the Client refusal.
