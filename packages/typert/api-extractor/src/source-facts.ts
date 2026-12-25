/** Select API roles and interpret framework operations on a completed source face. */
import ts from 'typescript'
import type { SourceProjection, SourceRoot } from '@deepseek-ai/dsh-typert-generator'
import { API_EXPORT_ENTRIES } from './api-export/index.ts'
import type { SourceDomain, SourceUse } from './source-evidence.ts'
import type { ScannedFace } from './api-graph.ts'
import { SourceProtocols } from './source-protocols.ts'

const DATA_DOMAINS: readonly SourceDomain[] = ['service', 'event', 'slot', 'slotFactory', 'remoteNamespaces', 'remoteEndpoints', 'remoteScopes']

/**
 * Only service maps expose nested APIs. Other domains select the public entries of the marked map itself.
 * @param context - the current compiler face and its role exports.
 * @returns the selected roots and a reader of the completed source analysis.
 */
export const apiProjection: SourceProjection<ScannedFace> = (context) => {
  const roles = context.exportsAt(API_EXPORT_ENTRIES[context.face])
  const entries = new Map<SourceDomain, ts.InterfaceDeclaration>()
  const roots: SourceRoot[] = []
  for (const domain of DATA_DOMAINS) {
    const name = domain.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()
    const declaration = roles.get(name)?.declarations?.find((node): node is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(node) && ts.isSourceFile(node.parent))
    if (!declaration) continue
    entries.set(domain, declaration)
    roots.push({ declaration, traversal: domain === 'service' ? 'nested' : 'direct' })
  }
  return {
    roots: roots.length ? roots : 'all',
    read(face) {
      const protocols = new SourceProtocols(face, roles)
      const domains: Partial<Record<SourceDomain, string>> = {}
      for (const [domain, declaration] of entries) {
        const item = face.declarationOf(declaration)
        if (item) domains[domain] = item.id
      }
      const uses: SourceUse[] = []
      for (const site of face.sites) {
        if ('call' in site) uses.push(protocols.call(site))
        else {
          const declaration = protocols.declaration(site.node)
          if (!declaration) continue
          const container = declaration.container ?? site.enclosing
          uses.push({ at: face.range(site.node), package: site.package, kind: 'declaration', marks: declaration.marks,
            ...(container === undefined ? {} : { container }) })
        }
      }
      const remoteNaming = protocols.remoteNaming()
      const { files, declarations, typeUses } = face.snapshot
      return { face: context.face, surfaceVersion: 1, callVersion: 1, files, declarations, typeUses, uses, domains,
        snapshot: face.snapshot, surface: face.surface, ...(remoteNaming ? { remoteNaming } : {}) }
    },
  }
}
