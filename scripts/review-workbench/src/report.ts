/** Combine independent analyzers over one merge-base comparison per PR. */
import type { Patch, Pull, Report, SourcePair } from './types.ts'
import { Repository, sourcePaths, changedLines } from './git.ts'
import { recurring, repeatedPatches } from './edits.ts'
import { analyzeTypes } from './typescript.ts'
import { analyzeTools } from './tools.ts'
import { analyzePersistence } from './persistence.ts'
import { keys, object, own } from './json.ts'

const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
function dependencies(report: Report, pair: SourcePair) {
  report.files.forEach((f, file) => {
    if (![f.path, f.oldPath].some(p => /(^|\/)package\.json$/.test(p))) return
    try {
      const prev = object(JSON.parse(pair.base.get(f.oldPath) || '{}'))
      const next = object(JSON.parse(pair.head.get(f.path) || '{}'))
      const packageName = next.name ?? prev.name ?? f.path
      if (typeof packageName !== 'string') throw new Error('Invalid package name')
      for (const section of sections) {
        const a = object(prev[section] ?? {}),
          b = object(next[section] ?? {})
        for (const name of keys(a, b)) {
          const before = own(a, name),
            after = own(b, name)
          if (before === after) continue
          if (
            (before !== undefined && typeof before !== 'string') ||
            (after !== undefined && typeof after !== 'string')
          )
            throw new Error('Non-string dependency value')
          const side = after === undefined ? 'base' : 'head'
          const inSection =
            (side === 'base' ? pair.base.get(f.oldPath) : pair.head.get(f.path))?.split('\n') ?? []
          const first = inSection.findIndex(row => row.includes(JSON.stringify(section)))
          const match = f.hunks
            .flatMap(h => [...changedLines(h)])
            .find(r => r.side === side && r.line > first && r.text.includes(JSON.stringify(name)))
          report.dependencies.push({
            package: packageName,
            name,
            section,
            before,
            after,
            source: { file, line: match?.line ?? 0, side },
          })
        }
      }
    } catch {
      report.notices.push({
        scope: 'Dependencies',
        file,
        message: `Cannot read package manifest · ${f.path}`,
      })
    }
  })
}
function checkTotals(files: Patch[], pull: Pull, report: Report) {
  const added = files.reduce((n, f) => n + f.additions, 0),
    deleted = files.reduce((n, f) => n + f.deletions, 0)
  if (
    (pull.changedFiles !== undefined && pull.changedFiles !== files.length) ||
    (pull.additions !== undefined && pull.additions !== added) ||
    (pull.deletions !== undefined && pull.deletions !== deleted)
  ) {
    report.notices.push({
      scope: 'Git',
      message: `Local comparison has ${files.length} files (+${added} −${deleted}). GitHub reports ${pull.changedFiles} files (+${pull.additions} −${pull.deletions}). Compare the pinned revisions before relying on these results.`,
    })
  }
}
/**
 * Compare one PR with its merge base, ignoring uncommitted files.
 * @param repo - Repository containing both revisions.
 * @param pull - Pinned PR metadata.
 * @param fetch - Allow fetching missing commits from origin.
 * @returns All patches, analysis results and notices.
 */
export function buildReport(repo: Repository, pull: Pull, fetch = false): Report {
  const head = repo.ensure(pull.headRefOid, fetch)
  const target = repo.ensure(pull.baseRefOid, fetch)
  return compareRevisions(repo, pull, repo.mergeBase(target, head))
}

/**
 * Compare two snapshots when the caller has already resolved the merge base.
 * @param repo - Repository containing both snapshots, possibly shallow.
 * @param pull - Pinned PR metadata.
 * @param base - Git merge base for the exact base and head commits.
 * @returns Patches and analysis for the single PR.
 */
export function compareRevisions(repo: Repository, pull: Pull, base: string): Report {
  const head = pull.headRefOid
  const files = repo.patches(base, head)
  const oldIndex = repo.tree(base),
    newIndex = repo.tree(head)
  const pair: SourcePair = {
    base: repo.read(oldIndex, sourcePaths(files, oldIndex, 'base')),
    head: repo.read(newIndex, sourcePaths(files, newIndex, 'head')),
  }
  const report: Report = {
    pull,
    base,
    files,
    notices: [],
    tools: [],
    toolSources: [],
    persistence: { roots: [], artifacts: [], storage: [] },
    cases: { added: [], removed: [] },
    declarations: [],
    generatedEntries: [],
    dependencies: [],
    repeated: repeatedPatches(files),
    replacements: recurring(files),
  }
  checkTotals(files, pull, report)
  dependencies(report, pair)
  analyzeTypes(report, pair, oldIndex, newIndex)
  analyzeTools(report, pair, oldIndex, newIndex, repo)
  analyzePersistence(report, pair)
  return report
}
