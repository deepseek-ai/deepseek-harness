import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { clientBundle } from '../tsdown.client.ts'

interface OfficialPreviewEntry {
  readonly default?: true
  readonly zh?: true
}

/**
 * Scan workspace packages under `packages/<group>/<pkg>/docs/` for `preview.svg` and `preview.zh.svg`
 * so official plugins render their hero preview synchronously on first paint without Host protocol changes.
 */
function scanOfficialPreviews(repoRoot: string): Record<string, OfficialPreviewEntry> {
  const packagesDir = join(repoRoot, 'packages')
  const found: [string, OfficialPreviewEntry][] = []
  for (const group of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    const groupDir = join(packagesDir, group.name)
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const pkgDir = join(groupDir, entry.name)
      const manifestPath = join(pkgDir, 'package.json')
      if (!existsSync(manifestPath)) continue
      const hasDefault = existsSync(join(pkgDir, 'docs', 'preview.svg'))
      const hasZh = existsSync(join(pkgDir, 'docs', 'preview.zh.svg'))
      if (!hasDefault && !hasZh) continue
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown }
      if (typeof manifest.name !== 'string') continue
      found.push([manifest.name, { ...hasDefault ? { default: true } : {}, ...hasZh ? { zh: true } : {} }])
    }
  }
  found.sort(([a], [b]) => a.localeCompare(b))
  return Object.fromEntries(found)
}

const base = clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true })
const OFFICIAL_PREVIEWS_DEFINE = JSON.stringify(scanOfficialPreviews(resolve(import.meta.dirname, '../../..')))

export default (options: Parameters<typeof base>[0]) =>
  base(options).map(config => ({
    ...config,
    define: {
      ...config.define,
      __DSH_OFFICIAL_PREVIEWS__: OFFICIAL_PREVIEWS_DEFINE,
    },
  }))
