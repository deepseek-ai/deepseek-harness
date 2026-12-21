/** Builtin HTML metadata and keyed body registration; assembly belongs to the package entry. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '../index.ts'
import type { DocumentPreviewDefinition } from '../document/registry.ts'
import { hostFileOf, locationOf } from '../rpc.ts'
import { HtmlBody } from './HtmlBody.tsx'
import type { HtmlBodyInjected } from './HtmlBody.tsx'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

/** HTML implementation identity, shared by metadata and the keyed slot. */
export const HTML_BODY_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/html'

/**
 * Describe the builtin HTML renderer's file types and loading mode.
 * @param title - locale-owned implementation name.
 * @returns metadata for complete HTML documents.
 */
export function htmlBodyDefinition(title: () => string): DocumentPreviewDefinition {
  return { id: HTML_BODY_ID, extensions: ['html', 'htm'], priority: 'builtin', title, loading: 'bytes-complete', wrap: false }
}

/**
 * Register the HTML dictionary, metadata and body with reversible effects.
 * @param ctx - owning plugin context.
 */
export function apply(ctx: Context): void {
  const t = ctx.locale.bind('documentHtml')
  ctx.effect(() => ctx.locale.register('documentHtml', { zh, en, ja, es, fr, de, ru, pt }))
  ctx.effect(() => ctx.documentPreviews.register(htmlBodyDefinition(() => t('title'))))
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register(
    {
      name: 'sidebar.right.tab.document', key: HTML_BODY_ID, locale: 'documentHtml',
      inject: (): HtmlBodyInjected => ({
        hooks: { interactivePreview: ctx.configForms.developerTools.enabled },
        readRelated: (address, relativePath, signal) => {
          const file = hostFileOf(address)
          const location = locationOf({ ...file, path: relativePath })
          return ctx.remote.workspaceFiles.readBytes(file.sessionId, location, { baseFile: file.path }, signal)
        },
      }),
    }, HtmlBody,
  )))
}
