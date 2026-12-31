# Agent Note: Offer session modes independently of recorded preset ids

Status: implemented

English | [中文](2026-12-27-session-mode-availability.zh.md)

## Problem

A Session or a scheduled task can outlive a choice in the mode picker. Removing a declaration can break continuation. Replacing its id in storage can also change the meaning of a user declaration with the same id.

## Decision

The [preset registry](../../../../packages/preset/agent-preset-registry/README.md) keeps the set of available choices separate from the declarations it can mount by id. Web and Desktop start with Agent Mode. The [session mode UI](../../../../packages/client/ui-agent-preset/README.md) owns Chat visibility. A manual choice takes precedence over automatic activation. Other clients still receive the registry’s full selection roster. Agent Mode handles documents, data analysis, software development and plugin creation. With Computer Use enabled, it can also operate authorized apps. The coding view changes presentation independently. The Legacy switch exposes direct tool calls for workflows that depend on them. Minimal remains available for recorded sessions and SDK comparisons.

A profile declaration wins over the built-in interpretation. Without a Creator declaration, the registry resolves a recorded Creator selection to Legacy for execution and display. The original id remains in the Session header, selection events and exports. This decision concerns which available plugins run a Session. It leaves the [versioned Session transformations](2026-08-31-released-session-format-migrations.md) independent of the installed profile.

## Alternatives considered

**Scan session history for Chat.** The UI plugin reads the current session’s import flag without scanning stored sessions at startup. The flag adds one Boolean per session to projection state and its checkpoint. Detection depends on the importer’s markers. A missing `request/header` alone would also match sessions blocked before their first model request.

**Rewrite recorded selections.** A stored id alone cannot distinguish a custom declaration from the former built-in. Rewriting that id would prevent the original profile from resolving it.

**Keep a separate Creator composition.** It would duplicate the coding tools and require another set of plugin and skill defaults. Page creation already receives an explicit task and the same skills as regular Agent Mode sessions.

## Consequences

The same historical id can resolve differently across profiles. A caller that needs the current display name or execution preset must use the registry. A caller that needs the original selection reads the log. The SDK generator omits the Web picker restrictions so that a deployment can select Minimal or Legacy directly.
