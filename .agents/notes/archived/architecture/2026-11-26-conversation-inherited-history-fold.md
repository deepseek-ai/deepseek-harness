# Agent Note: Inherited history folds in the Conversation binding

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-26-conversation-inherited-history-fold.zh.md)

## Problem

A side conversation forked by `/side` carries the whole history of its source. Its tab should show only the child's own content; the left Sidebar lists no side conversations, so the tab is the child's only view. Three places could hide the rows before the inherited `session/end-seed` marker: the Host history page, the Chat View, or the Conversation assembly between them.

## Decision

The fold is a property of the Conversation binding, declared by `ConversationBinding.setInheritedHistoryFolded(folded)` in [`assembly.ts`](../../../../packages/client/ui-conversation/src/client/conversation/assembly.ts) and published as `ConversationSnapshot.inheritedHistoryFolded`.

- While folded, the binding feeds the assembler only the marker and the entries after it, with `hasMore` covering the withheld rows. Every target, group, navigation index, and scroll anchor sees the same window; no view computes a cut. The cut applies to the window loaded when the fold is set; pages loaded afterwards are not cut, and the Chat requests none while folded. Unfolding re-assembles the full window.
- The snapshot reports whether rows were withheld, not the request. A side conversation opens with at most one Turn of its own, so the first history page always reaches past the marker; a long child whose reload no longer does withholds nothing and keeps its own older pages; paging back past the marker then shows the inherited rows until the next full re-assembly cuts them again.
- The side conversation plugin owns the policy: its resource provider folds the child while the tab retains it and unfolds on its abort signal, because the binding is shared with the main area and a resource reopened in the same synchronous flow folds again before the released generator resumes. The Chat View hides its own history control, requests no older pages, and keeps the whole-log outline out of the turn rail while the Conversation is folded; it carries no fold option and no reveal control.

## Alternatives considered

**Stop the Host history page at the marker for `origin: 'side'` Sessions.** A paging rule in the history controller hides the rows from every Client, including the Trajectory view and later consumers, and ties a presentation choice to the Session's origin. Review asked for the decision to live where Conversation nodes are computed.

**Slice the rows in the Chat View from a `foldInheritedHistory` owner prop.** The view then recomputes the divider position, the visible order, the turn items, and the outline, each of which the assembler already derives, and the prop asks every `conversation.session` host to choose a behavior that follows from being a side conversation. Review rejected both the placement and the option.

**Cut inside the Chat snapshot builder.** The builder is deterministic over events and has no publication path for a user toggle, so the toggle would need a rebuild trigger that the registry rebuild path does not offer.

## Consequences

- Rows before the marker leave the window for every target while folded, so a system prompt update in the child's first Turn is not visible until the history is revealed, as it is not when the same page is not loaded.
- Opening the side tab folds the child again; the fold lives with the binding and ends with the retention. While the tab is open, the same child opened in the main area is folded too.

## Testing

[`conversation-registry.client.spec.ts`](../../../../packages/client/ui-conversation/tests/conversation-registry.client.spec.ts) covers the cut, a fold set before the marker is loaded, and a fold set while not following; [`chat-view.client.spec.tsx`](../../../../packages/client/ui-chat/tests/chat-view.client.spec.tsx) covers the hidden history control and outline; the side conversation specs cover the fold on open and the unfold on release; [`sidechat.e2e.ts`](../../../../apps/web/tests/sidechat.e2e.ts) replays the folded tab and the reload.
