# Agent Note: Anthropic conversation updates on declared routes

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-08-anthropic-conversation-updates-on-declared-routes.zh.md)

## Problem

A pi-ai route sends [tool changes in history](2026-09-20-dynamic-tool-updates.md) only when its model carries `supportsMidConvoSystemMessages` and `supportsMidConvoToolChanges`. pi-ai's installed catalog sets both for the Claude models of its named providers. A hand-declared `anthropic-messages` route has no catalog entry, and a model released after the installed catalog has none on any route: pi-ai 1.3.0, which dsh 0.2.2-rc.5 ships, does not list `claude-fable-5-2`. A model without the fields sends the current tools in `tools` on every request.

When a skill adds tools during a tool round, that list changes while the open assistant message keeps its signed thinking, which [manual thinking requires](../../../../packages/llm/llm-pi-ai/README.md#known-limitations-and-deferred-work). An endpoint that binds thinking signatures to the request prefix then rejects each request of that round because the `tools` list differs from the one the thinking block was created with.

## Decision

The `anthropic-messages` compat gate offers `supportsMidConvoSystemMessages` and `supportsMidConvoToolChanges` on a route or a model. `conversationUpdates` reads them from the materialized model, so a route that declares both keeps its `tools` list and sends each change as a `tool_addition` or `tool_removal` block. A catalog route whose gateway does not forward these request forms sets a field to `false` over the catalog value. The other catalog-set Anthropic fields stay withheld, and both names stay withheld on the other protocols.

The compat gates withhold a field the installed catalog sets for a named vendor. These two fields are outside that class for two reasons. The gateway in front of the model decides whether `system` messages in history, the two block types, and the `inline-tools-2026-09-15` beta reach the model, and a private URL does not disclose that. The installed catalog cannot describe a model released after it.

## Alternatives considered

**Keep both fields withheld and name the catalog provider as the route.** A model the installed catalog does not list inherits nothing on that route either, and a gateway with its own provider id has no catalog route.

**Copy the capabilities from the catalog entry with the same model id.** A model that accepts a request form does not show that the gateway forwards it. A wrong inference fails every request after a tool change, and pi-ai has no such inference.

**Change only the replayed thinking.** Manual thinking requires the open assistant message of a tool round to keep its thinking block. Adaptive thinking omits the block and loses that reasoning. In both cases the changed `tools` list ends reuse of the cached prefix.

**Offer the tool-update fields of the Chat Completions and Responses protocols as well.** A changed tool list on those protocols ends prefix reuse, and no request failure is reported for it. Each field needs evidence from an endpoint that accepts its request form before configuration offers it.

## Consequences

A deployment states an endpoint capability that nothing verifies: a gateway that does not forward the declared request forms rejects requests after the first tool change. Declaring `supportsMidConvoSystemMessages` also sends later system prompts as `system` messages instead of `<system-reminder>` user messages and selects in-history prompt updates. That name is offered on one protocol and withheld on three, so a route of another protocol that sets it is told that the switch exists on `anthropic-messages`.

`compat-upgrade.spec.ts` pins the protocols that accept and refuse the two fields. `prefix-binding.spec.ts` sends a manual-thinking tool round with an added tool through pi-ai's serializer on a hand-declared route with and without the declaration. `conversation-updates.spec.ts` sends a tool removal through a catalog route that sets `supportsMidConvoToolChanges: false`. A live run with `claude-fable-5-2` through one gateway's Anthropic API deployment reproduced the rejection without the declaration and completed the round with it; an Azure-hosted deployment is not tested.

The [runtime-context note](../bug-fix/2026-10-11-process-specific-prompt-values-in-runtime-context.md) keeps process-specific values out of the system prompt whether or not a route declares the capability.
