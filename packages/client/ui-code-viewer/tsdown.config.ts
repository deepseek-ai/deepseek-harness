import { realpathSync } from 'node:fs'
import type { Rolldown, UserConfig } from 'tsdown'
import { clientBundle } from '../tsdown.client.ts'

const NODE_MODULES_MARKER = '/node_modules/'
const VIEWER_CORE_PACKAGES = new Set([
  '@codemirror/commands',
  '@codemirror/language',
  '@codemirror/search',
  '@codemirror/state',
  '@codemirror/streamparser',
  '@codemirror/view',
  '@lezer/common',
  '@lezer/highlight',
  '@marijn/find-cluster-break',
  'crelt',
  'style-mod',
  'w3c-keyname',
])
const VIEWER_OWN_MODULES = /(?:^|\/)(?:src|lib\/types)\/client\/(?:code-viewer(?:\.module\.css|\.[jt]sx?)|editor\.[jt]s|search-panel\.[jt]s|grammar\.[jt]s)(?:$|\.)/u

function packageOfNodeModule(normalizedId: string): { readonly pkg: string; readonly rest: string } | undefined {
  const marker = normalizedId.lastIndexOf(NODE_MODULES_MARKER)
  if (marker < 0) return undefined
  const rest = normalizedId.slice(marker + NODE_MODULES_MARKER.length)
  const parts = rest.split('/')
  const pkg = parts[0]?.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  if (pkg === undefined || pkg === '') return undefined
  return { pkg, rest }
}

/** Whether a module belongs in the shared `client.code-viewer.js` core chunk loaded on first viewer mount. */
function isViewerCoreModule(rawId: string, ownPrefix: string): boolean {
  const id = rawId.replaceAll('\\', '/')
  if (id.includes(ownPrefix) && !id.includes(NODE_MODULES_MARKER)) {
    return VIEWER_OWN_MODULES.test(id)
  }
  const resolved = packageOfNodeModule(id)
  return resolved !== undefined && VIEWER_CORE_PACKAGES.has(resolved.pkg)
}

/**
 * Derive a deterministic `CLIENT_CHUNK_FILE`-compliant stem (`client.<stem>.js`) for one split chunk. `@codemirror/lang-*`
 * entries all sit at `dist/index.js`, whose default `[name]` collides on `dist` (`client2.dist.js`, rejected by
 * `CLIENT_CHUNK_FILE`); naming each chunk by its owning source or package keeps every lazy grammar and shared parser
 * helper on a stable `client.<stem>.js` path.
 */
function selectChunkStem(chunk: Rolldown.PreRenderedChunk, ownPrefix: string): string {
  if (chunk.name === 'code-viewer') return 'code-viewer'
  for (const rawId of chunk.moduleIds) {
    const id = rawId.replaceAll('\\', '/')
    if (id.startsWith(ownPrefix) && !id.includes(NODE_MODULES_MARKER)) return chunk.name
  }
  const packages = new Set<string>()
  for (const rawId of chunk.moduleIds) {
    const resolved = packageOfNodeModule(rawId.replaceAll('\\', '/'))
    if (resolved === undefined) continue
    const mode = /^@codemirror\/legacy-modes\/mode\/([A-Za-z0-9][A-Za-z0-9._-]*)\.js$/u.exec(resolved.rest)?.[1]
    if (mode !== undefined) return `mode-${mode}`
    const lang = /^@codemirror\/(lang-[A-Za-z0-9._-]+)\//u.exec(resolved.rest)?.[1]
    if (lang !== undefined) return lang
    packages.add(resolved.pkg)
  }
  if (packages.has('@lezer/lr')) return 'lezer-lr'
  if (packages.has('@codemirror/autocomplete')) return 'codemirror-autocomplete'
  const firstPackage = [...packages].sort()[0]
  if (firstPackage !== undefined) return firstPackage.replace(/^@/u, '').replaceAll('/', '-')
  return chunk.name.replace(/^[^A-Za-z0-9]+/u, '') || 'chunk'
}

export default (options: Parameters<ReturnType<typeof clientBundle>>[0]): UserConfig[] => {
  const ownPrefix = `${realpathSync(import.meta.dirname).replaceAll('\\', '/')}/`
  return clientBundle(import.meta.dirname, ['lib/types/index.js'])(options).map((config) => {
    if (config.name?.endsWith('/client') !== true) return config
    const baseOutput = config.outputOptions && !Array.isArray(config.outputOptions) ? config.outputOptions : {}
    return {
      ...config,
      outputOptions: {
        ...baseOutput,
        codeSplitting: {
          groups: [
            {
              name: 'code-viewer',
              test: id => isViewerCoreModule(id, ownPrefix),
            },
          ],
        },
        chunkFileNames: chunk => `client.${selectChunkStem(chunk, ownPrefix)}.js`,
      },
    }
  })
}
