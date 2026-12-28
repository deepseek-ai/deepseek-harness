/** Write one checkout's source evidence. Neither the target packages nor their generated modules run. */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { extractApiEvidence, PreviewSnapshot, readOfficialAssembly } from '@deepseek-ai/dsh-typert-api-extractor'
import { readWorkspacePackages } from './local-bundle-registry.ts'

/**
 * Read Git HEAD and whether the index or worktree has changes, including untracked but not ignored files.
 * @param root - Checkout directory passed to Git.
 * @param expectedCommit - Required HEAD of a clean checkout; omit for a local working-tree export.
 * @returns the commit and dirty state reported by separate Git reads, not an atomic source snapshot.
 * @throws when Git fails, HEAD differs, or an exact commit export has working-tree changes.
 */
export function readCheckoutSource(root: string, expectedCommit?: string): { commit: string; dirty: boolean } {
  const commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (expectedCommit !== undefined && expectedCommit !== commit) throw new Error('The checkout no longer matches the requested commit')
  const status = execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' })
  const dirty = status.trim().length !== 0
  if (expectedCommit !== undefined && dirty) {
    throw new Error('The checkout has uncommitted changes; commit or stash them, or omit --commit for a local preview')
  }
  return { commit, dirty }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    root: { type: 'string' }, out: { type: 'string' },
    assembly: { type: 'boolean' }, format: { type: 'string', default: 'json' }, commit: { type: 'string' },
  } })
  if (!values.out || (values.format !== 'json' && values.format !== 'preview')) {
    throw new Error('Usage: export-api-evidence --out <path> [--root <checkout>] [--assembly] [--format json|preview]')
  }
  const preview = values.format === 'preview'
  const root = resolve(values.root ?? process.cwd())
  const out = resolve(values.out)
  if (existsSync(out) && (!preview || readdirSync(out).length !== 0)) throw new Error(`Output exists: ${out}`)
  const { commit, dirty } = readCheckoutSource(root, values.commit)
  if (dirty) console.warn('api evidence: exporting local working-tree changes; the HEAD commit alone does not identify these contents')
  let assembly: ReturnType<typeof readOfficialAssembly> | undefined
  if (values.assembly || preview) {
    try {
      assembly = readOfficialAssembly(root, readWorkspacePackages(root))
    } catch (error) {
      if (!preview) throw error
      console.warn('api evidence: the selected checkout did not supply a valid structural assembly recipe')
    }
  }
  const evidence = extractApiEvidence(root)
  if (evidence.faces.length === 0) throw new Error('No selected Host or Client projects were found; no evidence was written')
  if (preview) {
    new PreviewSnapshot({ commit, dirty, evidence, assembly: assembly ?? { unavailable: 'No valid structural assembly recipe for this checkout' } }).writeTo(out)
  } else {
    const snapshot = { schema: 'typert-source-evidence/1', commit, dirty, ...evidence, assembly }
    writeFileSync(out, `${JSON.stringify(snapshot)}\n`, { flag: 'wx' })
  }
}
