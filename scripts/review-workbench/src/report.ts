/** Combine independent analyzers over one merge-base comparison per PR. */
import { totalsMatch, type Patch, type Pull, type Report, type SourcePair } from './types.ts'
import { Repository, sourcePaths, changedLines, versionOnlyManifests } from './git.ts'
import { recurring, repeatedPatches } from './edits.ts'
import { manifest, sourceFile, svgFile } from './paths.ts'
import { analyzeTypes } from './typescript.ts'
import { analyzeTools } from './tools.ts'
import { analyzePersistence } from './persistence.ts'
import { difference, keys, object, own } from './json.ts'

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
            ...difference(before, after),
            source: { file, line: match?.line ?? 0, side },
          })
        }
      }
    } catch {
      report.notices.push({
        scope: 'dependencies',
        file,
        message: `Cannot read package manifest · ${f.path}`,
      })
    }
  })
}
function checkTotals(files: Patch[], pull: Pull, report: Report) {
  const added = files.reduce((n, f) => n + f.additions, 0),
    deleted = files.reduce((n, f) => n + f.deletions, 0)
  if (!totalsMatch(pull, files)) {
    report.notices.push({
      scope: 'git',
      message: `Local comparison has ${files.length} files (+${added} −${deleted}). GitHub reports ${pull.changedFiles} files (+${pull.additions} −${pull.deletions}). Compare the pinned revisions before relying on these results.`,
    })
  }
}
/**
 * Compare one PR with its merge base, ignoring uncommitted files.
 * @param repo - Repository containing both revisions.
 * @param pull - Pinned PR metadata.
 * @param fetch - Fetch missing commits from origin if true. Otherwise require local objects.
 * @returns All patches, analysis results and notices.
 * @throws If the revisions cannot be read or the patch is inconsistent.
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
  const encoding = new Set<string>()
  const files = repo.patches(base, head, encoding)
  const oldIndex = repo.tree(base),
    newIndex = repo.tree(head)
  const notices: Report['notices'] = []
  const manifestPaths = new Set(
    files.filter(f => !f.binary && f.status === 'M' && f.oldPath === f.path && manifest.test(f.path)).map(f => f.path),
  )
  const skipped = versionOnlyManifests(
    files,
    repo.read(oldIndex, manifestPaths, encoding),
    repo.read(newIndex, manifestPaths, encoding),
  )
  const oldPaths = sourcePaths(files, oldIndex, 'base', skipped)
  const newPaths = sourcePaths(files, newIndex, 'head', skipped)
  const overBudget = repo.exceedsSourceBudget(oldIndex, oldPaths) || repo.exceedsSourceBudget(newIndex, newPaths)
  if (overBudget) {
    for (const paths of [oldPaths, newPaths]) {
      for (const path of paths) if (sourceFile.test(path)) paths.delete(path)
    }
    notices.push({
      scope: 'sources',
      message: 'Skipped API, test title and source matching. A revision exceeds 4096 source files or 32 MiB of source.',
    })
  }
  const pair: SourcePair = {
    base: repo.read(oldIndex, oldPaths, encoding),
    head: repo.read(newIndex, newPaths, encoding),
  }
  // A hunk can omit the opening SVG tag, definitions and unchanged shapes.
  for (const f of files) {
    const old = svgFile.test(f.oldPath) && f.status !== 'A' && pair.base.get(f.oldPath)
    const next = svgFile.test(f.path) && f.status !== 'D' && pair.head.get(f.path)
    if (old || next) {
      f.svg = {}
      if (old && old !== next) f.svg.base = old
      if (next) f.svg.head = next
    }
  }
  const report: Report = {
    pull,
    base,
    files,
    notices,
    tools: [],
    toolSources: [],
    persistence: { roots: [], artifacts: [], storage: [] },
    cases: { added: [], removed: [] },
    declarations: [],
    generatedEntries: [],
    dependencies: [],
    repeated: repeatedPatches(files),
    replacements: recurring(files, notices),
  }
  for (const path of encoding) {
    report.notices.push({ scope: 'encoding', message: 'Non-UTF-8 bytes in ' + path + '. Check the original Git object.' })
  }
  checkTotals(files, pull, report)
  dependencies(report, pair)
  if (!overBudget) {
    const candidates = analyzeTypes(report, pair, oldIndex, newIndex)
    report.toolSources = candidates.toolSources
    report.persistence.storage = candidates.storage
  }
  analyzeTools(report, pair, oldIndex, newIndex, repo)
  analyzePersistence(report, pair)
  return report
}
