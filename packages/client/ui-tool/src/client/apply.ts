/** Register the Tool call tree, details renderer, and built-in atomic views. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { toolFileInject } from './tool/file-menu.ts'
import { ToolCallTree } from './tool/ToolCallTree.tsx'
import { ToolCallAnnotations } from './tool/components/ToolCallAnnotations.tsx'
import { CONVERSATION_NS as NS } from './locale.ts'
import { askQuestionToolview } from './tool/toolviews/ask-question-row.tsx'
import { bashToolviewSample } from './tool/toolviews/bash-sample.tsx'
import { fileMutationToolview } from './tool/toolviews/file-mutation-row.tsx'
import { readToolview } from './tool/toolviews/read-row.tsx'
import { readImageToolview } from './tool/toolviews/read-image-row.tsx'
import { officeToolview } from './tool/toolviews/office-row.tsx'
import { searchToolview } from './tool/toolviews/search-row.tsx'
import { sourceCodeToolview } from './tool/toolviews/source-code-row.tsx'
import { detailsToolview } from './tool/toolviews/details-row.tsx'
import { todoToolview } from './tool/toolviews/todo-row.tsx'
import { webToolview } from './tool/toolviews/web-row.tsx'

/** Required services: Slots, live Session paths, and the Remote face carrying the Host home used for POSIX `~`. */
export const inject = ['slots', 'remote', 'sessions']

/**
 * Mount the whole-Tool renderers and built-in atomic Tool registrations.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  // Every Tool row subscribes, so one Cordis listener fans out instead of one per row.
  const remote = ctx.remote
  const hostListeners = new Set<() => void>()
  ctx.on('connection/reset', () => {
    for (const listener of [...hostListeners]) listener()
  })
  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => remote.$host,
    subscribe: (listener) => {
      hostListeners.add(listener)
      return () => { hostListeners.delete(listener) }
    },
  }
  const fileInject = toolFileInject(ctx)
  const toolInject = (sessionId: Parameters<typeof fileInject>[0]) => ({ ...fileInject(sessionId), hooks: { hostInfo } })
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'tool-call',
    locale: NS,
    children: {
      'tool.call.toolview': { kind: 'keyed', scope: 'session' },
      'tool.call.annotation': { kind: 'list', scope: 'session', inline: true },
    },
    inject: toolInject,
  }, ToolCallTree))

  ctx.slots.registerFactory({
    name: 'tool.call.annotations',
    scope: 'session',
    children: { 'tool.call.annotation': { kind: 'list', scope: 'session' } },
  }, ToolCallAnnotations)

  ctx.plugin(bashToolviewSample)
  ctx.plugin(readToolview)
  ctx.plugin(readImageToolview)
  ctx.plugin(officeToolview)
  ctx.plugin(fileMutationToolview)
  ctx.plugin(searchToolview)
  ctx.plugin(sourceCodeToolview)
  ctx.plugin(webToolview)
  ctx.plugin(todoToolview)
  ctx.plugin(detailsToolview)
  ctx.plugin(askQuestionToolview)
}
