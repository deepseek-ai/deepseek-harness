/** Compare logical tool inputs when a scenario begins or stops sharing another scenario's snapshot. */
import { parse } from 'yaml'
import type { Repository } from './git.ts'
import type { Report, SourcePair } from './types.ts'
import { object } from './json.ts'

const manifest = /^snapshots\/([^/]+)\/([^/]+)\/snapshot\.yml$/
const schema = 'tool-schemas.expected.json'

interface Scenario {
  file: number
  before: string
  after: string
}
function resolve(path: string, body: string | undefined) {
  const match = manifest.exec(path)
  if (!match || !body) return ''
  const data = object(parse(body, { maxAliasCount: 0 }))
  const relative = object(data.header ?? {}).toolSchemasSource ?? match[2]
  if (
    typeof relative !== 'string' ||
    !/^[-.\w]+(?:\/[-.\w]+)?$/.test(relative) ||
    relative.split('/').some(x => x === '.' || x === '..')
  )
    throw new Error('Invalid toolSchemasSource')
  const id = relative.includes('/') ? relative : String(match[1]) + '/' + relative
  return 'snapshots/' + id + '/' + schema
}
/**
 * Resolve shared snapshot tool schemas within each revision.
 * @param repo - Repository containing both revisions.
 * @param report - Report receiving the comparison.
 * @param pair - Original and revised Git blobs.
 * @param base - Original revision or document.
 * @param head - Revised revision or document.
 * @returns Scenario pairs and the file indices they replace.
 */
export function resolveScenarios(
  repo: Repository,
  report: Report,
  pair: SourcePair,
  base: Map<string, string>,
  head: Map<string, string>,
) {
  const items: Scenario[] = []
  const replaced = new Set<number>()
  const oldPaths = new Set<string>(),
    newPaths = new Set<string>()
  report.files.forEach((f, file) => {
    if (!manifest.test(f.path) && !manifest.test(f.oldPath)) return
    try {
      const before = resolve(f.oldPath, pair.base.get(f.oldPath))
      const after = resolve(f.path, pair.head.get(f.path))
      if (before === after) return
      const related = report.files.findIndex(
        p =>
          p.path === f.path.replace(/snapshot\.yml$/, schema) ||
          p.oldPath === f.oldPath.replace(/snapshot\.yml$/, schema),
      )
      if (related >= 0 && (!before || !after)) return
      const shared =
        pair.head.get(f.path)?.includes('toolSchemasSource') ||
        pair.base.get(f.oldPath)?.includes('toolSchemasSource')
      if (!shared) return
      if ((before && !base.has(before)) || (after && !head.has(after)))
        throw new Error('Referenced schema is absent from its revision')
      if (before) oldPaths.add(before)
      if (after) newPaths.add(after)
      items.push({ before, after, file })
      if (['D', 'A'].includes(report.files[related]?.status ?? '')) replaced.add(related)
    } catch (error) {
      report.notices.push({
        file,
        scope: 'Tool schemas',
        message: error instanceof Error ? error.message : 'Unknown scenario reference',
      })
    }
  })
  for (const [k, v] of repo.read(base, oldPaths)) pair.base.set(k, v)
  for (const [k, v] of repo.read(head, newPaths)) pair.head.set(k, v)
  return { items, replaced }
}
