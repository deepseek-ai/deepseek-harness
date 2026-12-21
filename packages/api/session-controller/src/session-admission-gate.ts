/**
 * Prevent archived or deleting Sessions and their descendants from running model steps. Check retained ancestry too
 * because an intermediate Session may already have been released.
 * @see [Use this package](../README.md#use-this-package)
 */

import type { Context, Plugin } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'

/**
 * The gate as a plugin for `ctx.plugin(...)`: it loads once the Agent
 * registry, Session store, and Workspace registry are available and unwinds
 * with the plugin's fiber. A late waking delivery to a blocked Session — a
 * subagent settlement, a queued follow-up — proposes a step the gate rejects,
 * which the loop ends as `blocked` without a request; unarchiving lifts the
 * gate for the whole lineage, and a deletion keeps it until its members are
 * gone.
 */
export const SessionAdmissionGate: Plugin.Object<void> = {
  name: 'session-admission-gate',
  inject: ['agents', 'sessions', 'workspaceRegistry'],
  apply(ctx: Context): void {
    ctx.on('agent/pre-step', (payload, next) =>
      underBlockedSession(ctx, payload.agent)
        ? Promise.resolve({ kind: 'reject' as const })
        : next())
  },
}

/**
 * Whether the Agent's Session, or a Session above it in its subagent lineage,
 * is archived or marked for deletion. This header-only check follows the
 * durable fields through subagent-origin Sessions only: a fork of a blocked
 * Session is an independent conversation. The Subagent runtime separately
 * checks managed ancestry when an intermediate Session is unavailable here.
 * @param ctx - Host context.
 * @param agent - the Agent proposing a step.
 * @returns whether a blocked Session owns the step.
 */
export function underBlockedSession(ctx: Context, agent: Agent): boolean {
  let header = agent.session.header
  const visited = new Set<SessionId>()
  while (!visited.has(header.id)) {
    if (ctx.workspaceRegistry.isSessionBlocked(header.id)) return true
    visited.add(header.id)
    if (header.origin !== 'subagent' || header.parentSession === undefined) return false
    const parent = ctx.sessions.get(header.parentSession)
    if (parent === undefined) return ctx.workspaceRegistry.isSessionBlocked(header.parentSession)
    header = parent.header
  }
  return false
}
