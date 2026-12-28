/** A comparison reads objects from Git. No file in the working tree participates in the patch. */
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { posix } from 'node:path'
import { lineRows } from './lines.ts'
import { isUtf8 } from 'node:buffer'
import { isDeepStrictEqual } from 'node:util'
import { commandOptions } from './process.ts'
import { decision, inventory, manifest, scenario, sourceFile, sourceRole, svgFile, toolArtifact } from './paths.ts'
import { record } from './json.ts'
import { objectId } from './github.ts'
import type { Patch, Role, Hunk } from './types.ts'

const maxBytes = 256 * 1024 * 1024
function run(dir: string, args: string[], input?: string) {
  try {
    return execFileSync('git', ['--literal-pathspecs', '-C', dir, ...args], {
      ...commandOptions('git', args[0] === 'fetch'),
      input,
      maxBuffer: maxBytes,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOBUFS')
      throw new Error('Git output exceeds 256 MiB. Split the comparison into smaller revisions.', { cause: error })
    throw error
  }
}

// Preserve invalid bytes as hex instead of folding different filenames into the same replacement character.
function gitPath(raw: string) {
  const bytes = Buffer.from(raw, 'latin1')
  if (isUtf8(bytes)) return bytes.toString()
  return '[non-UTF-8 path 0x' + bytes.toString('hex') + ']'
}

function common(dir: string) {
  return realpathSync(run(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).toString().trim())
}

const previewHome = 'packages/experimental/webworker-runtime/tests/fixtures/vfs-example/home/'

function generated(p: string): boolean {
  if (p.startsWith(previewHome)) {
    const file = p.slice(previewHome.length)
    return /^(?:sessions\/--dsh-workspace--\/[^/]+\/session\.v\d+\.jsonl|storages\/[^/]+\.json)$/.test(file)
  }
  return (
    /^(THIRD_PARTY_NOTICES\.md|docs\/(cli-help[^/]*|cordis-api\/[^/]+|agent-lifecycle)(\.zh)?\.md)$/.test(p) ||
    /^packages\/(core\/session\/src\/known-event-types|session\/session-format-catalog\/src\/generated)\.ts$/.test(p) ||
    /\.i18n\.yaml$|^packages\/.*\/(api|slot)-catalog\.ts$/.test(p) ||
    /^docs\/(persistence-schema\.json|(.+-)?(config|tool|persistence)-catalog\.)/.test(p) ||
    /^docs\/(event-producer-consumer\.|module-graph\.|dependency-catalog\.json)/.test(p) ||
    /^docs\/persistence-changes\/.+\.schema\.json|\/native\/protocol\.schema\.json$/.test(p) ||
    /\.generated\.|\/dsh-doc\/references\/packages\.md$|\/generated-remote-stub\.ts$/.test(p) ||
    /(^|\/)(pnpm-lock\.yaml|packages\.lock\.json|package-lock\.json|Cargo\.lock|uv\.lock)$/.test(p) ||
    /^api-report\/[^/]+\/[^/]+\.md$/.test(p) ||
    p === '.agents/notes/archived/manifest.json' ||
    /^packages\/bundle\/sdk-preset\/presets\/[^/]+\.patch\.yml$/.test(p)
  )
}

const testDriver = /\.(?:spec|test|e2e|bench|snapshot)\.[cm]?[jt]sx?$/
const testData = /(^|\/)(?:__fixtures__|fixtures|testdata|__mocks__)\//
const testDir = /(^|\/)(?:tests?|Tests|__tests__|desktop-tests|e2e|fuzz)\//
const buildScript = /^(?:apps\/[^/]+|packages\/[^/]+\/[^/]+|native\/[^/]+)\/scripts\//
const languageFile = /(?:^|\/)locales?\/(?:[^/]+\/)?[a-z]{2}(?:[-_][a-zA-Z0-9]+)*\.json$/
const media = /\.(?:avif|bmp|gif|icns|ico|jpe?g|png|svg|webp|mp3|ogg|wav|mp4|webm|otf|ttf|woff2?)$/i

function dictionary(p: string, name: string): boolean {
  if (languageFile.test(p) || /\/_locales\/[^/]+\/messages\.json$/.test(p)) return true
  if (/(?:^|-)locales?\.ts$/.test(name)) return true
  return p.includes('/locales/') && name.endsWith('.ts') && name !== 'index.ts'
}

/**
 * Assign one file group independently of semantic filters. Test inputs can
 * include entire packages, while test-support workspaces have real manifests.
 * @param p - Repository-relative Git path.
 * @returns Primary file group.
 */
export function role(p: string): Role {
  const name = posix.basename(p)
  if (p.startsWith('snapshots/')) {
    if (p === 'snapshots/AGENTS.md') return 'docs'
    if (/^snapshots\/[^/]+\/[^/]+\/workspace\//.test(p)) return 'tests'
    if (scenario.test(p) || /^session(?:\.\d+)?(?:\.v\d+)?\.jsonl$/.test(name) ||
      name.includes('.expected.') || p.includes('/workspace.expected/')) return 'output'
    return 'tests'
  }
  if (/^vitest\.[^/]+\.ts$/.test(p) || p === '.pnpmfile.cjs') return 'config'
  if (/(^|\/)(workspace\.expected|__snapshots__)\//.test(p) || name.endsWith('.snap')) return 'output'
  // The expected-output suite stores executable *.expected.e2e.ts files alongside its baselines.
  if (testDriver.test(name)) return 'tests'
  if (/(^|\/)expected\//.test(p) || /(^|\.)expected\./.test(name) || /^scripts\/snapshots\/.*\.jsonl?$/.test(p)) return 'output'
  if (generated(p)) return 'generated'
  if (testData.test(p)) return 'tests'
  if (/^(packages|apps)\/.*\/SKILL\.md$/.test(p) && !testDir.test(p)) return 'code'
  if (/\.(md|mdx|rst)$/.test(name)) return 'docs'
  if (testDir.test(p) || /^test_.+\.py$|^conftest\.py$|_test\.(go|py)$|(?:^|_)tests?\.rs$|^test_support\.rs$/.test(name))
    return 'tests'
  if (manifest.test(p) || /^(?:tsconfig[^/]*\.json|.*\.config\.[^/]+|tsdown\.[^/]+\.ts)$/.test(name)) return 'config'
  if (/(^|\/)(benchmarks|test-support)\//.test(p)) return 'tests'
  if (media.test(name)) return 'media'
  if (/\.txt$|^docs\/|^\.agents\/notes\/|\/docs\//.test(p)) return 'docs'
  if (/^(scripts|\.github|\.agents)\//.test(p) || buildScript.test(p) ||
    /\/native\/(?:[^/]+\/)*scripts\/|\/native\/build\.mjs$/.test(p) || name === 'build.rs') return 'config'
  if (dictionary(p, name)) return 'locale'
  const code = sourceFile.test(name) ||
    /\.(?:css|scss|vue|svelte|c|cc|h|hpp|cxx|cpp|inc|cs|m|mm|rs|py|swift|sql|kt|java|go|rb|zig|html|s|S|hlsl|metal)$/.test(name)
  return code ? 'code' : 'config'
}
function parsePatch(text: string, file: Patch) {
  const parts = text.replace(/\n$/, '').split(/^@@ /m)
  file.metadata.push(...(parts.shift() ?? '')
    .split('\n')
    .slice(1)
    .filter(s => s && !/^(index |--- |\+\+\+ |rename (from|to) )/.test(s)))
  let plus = 0,
    minus = 0
  for (const part of parts) {
    const [header = '', ...lines] = part.replace(/\n$/, '').split('\n')
    const match = /^-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(header)
    if (!match) throw new Error(`Invalid Git hunk in ${file.path}`)
    let oldCount = 0,
      newCount = 0
    for (const l of lines) {
      if (l.startsWith('+')) {
        plus++
        newCount++
      } else if (l.startsWith('-')) {
        minus++
        oldCount++
      } else if (l.startsWith(' ')) {
        oldCount++
        newCount++
      } else if (!l.startsWith('\\')) throw new Error(`Unknown diff line in ${file.path}`)
    }
    if (oldCount !== Number(match[2] ?? 1) || newCount !== Number(match[4] ?? 1))
      throw new Error(`Incomplete hunk for ${file.path}`)
    file.hunks.push({ oldStart: Number(match[1]), newStart: Number(match[3]), context: match[5] ?? '', lines })
  }
  return { plus, minus }
}

function attachPatches(files: Patch[], data: Buffer, issues: Set<string>) {
  // A mode change from file to symlink has one numstat row but separate deletion and addition patches.
  const parts = data.toString('latin1').split(/(?:^|\n)diff --git /).slice(1)
  let cursor = 0
  for (const file of files) {
    let plus = 0
    let minus = 0
    const count = file.status === 'T' ? 2 : 1
    const header = parts[cursor]?.split('\n', 1)[0]
    for (let part = 0; part < count; part++) {
      const block = parts[cursor++]
      if (!block || !header || !block.startsWith(header + '\n'))
        throw new Error('Inconsistent Git patch blocks for ' + file.path)
      const bytes = Buffer.from(block, 'latin1')
      if (!isUtf8(bytes)) issues.add(file.path)
      const result = parsePatch(bytes.toString(), file)
      plus += result.plus
      minus += result.minus
    }
    if (!file.binary && (plus !== file.additions || minus !== file.deletions))
      throw new Error(`Diff totals disagree for ${file.path}`)
  }
  if (cursor !== parts.length) throw new Error('Git returned more patch blocks than files')
}

/**
 * Enumerate edited rows with one-based source coordinates.
 * @param hunk - Original patch hunk.
 * @returns Changed lines on either side.
 */
export function* changedLines(hunk: Hunk) {
  for (const row of lineRows(hunk)) {
    if (row.op === '+') yield { side: 'head' as const, line: row.head, text: row.text }
    if (row.op === '-') yield { side: 'base' as const, line: row.base, text: row.text }
  }
}

/** Read Git objects without checking out either revision or executing diff drivers. */
export class Repository {
  readonly dir: string
  readonly repo: string
  /**
   * @param repo - Working or bare repository.
   * @param worktree - Optional existing linked checkout for ref resolution. Defaults to repo.
   * @throws If the two directories do not share a repository.
   */
  constructor(repo: string, worktree?: string) {
    this.repo = realpathSync(repo)
    this.dir = realpathSync(worktree ?? repo)
    if (common(this.repo) !== common(this.dir))
      throw new Error('--worktree must belong to the repository passed to --repo')
    if (worktree && this.git('rev-parse', '--is-inside-work-tree').trim() !== 'true')
      throw new Error('--worktree must be a working tree')
  }
  git(...args: string[]) {
    return run(this.dir, args).toString('utf8')
  }
  remote() {
    const name = this.git('remote', 'get-url', 'origin').trim()
    const match = /(?:^|[\/@])github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(name)
    if (!match?.[1]) throw new Error('Cannot infer a GitHub repository from origin. Specify --github OWNER/REPO.')
    return match[1]
  }
  resolve(ref: string) {
    return this.git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
  }
  ensure(sha: string, fetch: boolean) {
    if (!objectId.safeParse(sha).success) throw new Error('Invalid commit ID in PR metadata')
    try {
      return this.resolve(sha)
    } catch (error) {
      if (!fetch) throw new Error(`Missing Git revision ${sha}. Fetch it or pass --fetch.`, { cause: error })
    }
    this.git('fetch', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', sha)
    return this.resolve(sha)
  }
  mergeBase(base: string, head: string) {
    try {
      return this.git('merge-base', base, head).trim()
    } catch (error) {
      if (!(error instanceof Error && 'status' in error && error.status === 1)) throw error
      const shallow = this.git('rev-parse', '--is-shallow-repository').trim() === 'true'
      const remedy = shallow ? 'Fetch more history with git fetch --unshallow.' : 'Choose revisions with shared history.'
      throw new Error(`No merge base for ${base} and ${head}. ${remedy}`, { cause: error })
    }
  }
  patches(base: string, head: string, issues = new Set<string>()) {
    const diff = (arg: string[]) =>
      run(this.dir, [
        '-c',
        'diff.algorithm=myers',
        '-c',
        'diff.suppressBlankEmpty=false',
        'diff',
        '--no-relative',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--find-renames=50%',
        '-l5000',
        ...arg,
        base,
        head,
        '--',
      ])
    const tokens = diff(['--numstat', '-z']).toString('latin1').split('\0')
    const statuses = diff(['--name-status', '-z']).toString('latin1').split('\0')
    const patches: Patch[] = []
    let j = 0
    for (let i = 0; tokens[i]; i++) {
      const [a, d, ...parts] = (tokens[i] ?? '').split('\t')
      const joined = parts.join('\t')
      const oldRaw = joined || tokens[++i]
      const raw = joined || tokens[++i]
      if (!oldRaw || !raw) throw new Error('Missing path in Git diff')
      const status = statuses[j++]?.[0]
      if (statuses[j++] !== oldRaw || (status === 'R' && statuses[j++] !== raw))
        throw new Error('Git path and status order disagree')
      if (status !== 'A' && status !== 'D' && status !== 'R' && status !== 'M' && status !== 'T')
        throw new Error('Unknown Git file status')
      const oldPath = gitPath(oldRaw)
      const path = gitPath(raw)
      if (!isUtf8(Buffer.from(oldRaw + raw, 'latin1'))) issues.add(path)
      patches.push({
        path,
        oldPath,
        status,
        additions: Number(a) || 0,
        deletions: Number(d) || 0,
        binary: a === '-',
        metadata: [],
        hunks: [],
        role: role(path),
      })
    }
    attachPatches(patches, diff(['--patch', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/']), issues)
    return patches
  }
  tree(sha: string) {
    const index = new Map<string, string>()
    for (const entry of run(this.dir, ['ls-tree', '-rz', '--full-tree', sha]).toString('latin1').split('\0')) {
      if (!entry) continue
      const tab = entry.indexOf('\t')
      const [, kind, id] = entry.slice(0, tab).split(' ')
      if (kind === 'blob' && id) index.set(gitPath(entry.slice(tab + 1)), id)
    }
    return index
  }
  /**
   * Limit compiler inputs before fetching file contents into memory.
   * @param index - The revision's blob index.
   * @param paths - Selected analysis inputs.
   * @returns Whether the count or combined byte size exceeds the compiler budget.
   */
  exceedsSourceBudget(index: Map<string, string>, paths: Set<string>) {
    const ids = [...paths].filter(k => sourceFile.test(k) && index.has(k)).map(k => index.get(k))
    if (ids.length > 4096) return true
    if (!ids.length) return false
    const sizes = run(this.dir, ['cat-file', '--batch-check=%(objectsize)'], ids.join('\n') + '\n')
    const bytes = sizes.toString().trim().split('\n').reduce((sum, value) => sum + Number(value), 0)
    if (!Number.isSafeInteger(bytes)) throw new Error('Git could not measure the compiler inputs.')
    return bytes > 32 * 1024 * 1024
  }

  read(index: Map<string, string>, paths: Set<string>, issues = new Set<string>()) {
    const keys = [...paths].filter(k => index.has(k)),
      result = new Map<string, string>()
    for (let start = 0; start < keys.length; start += 128) {
      const batch = keys.slice(start, start + 128)
      const data = run(this.dir, ['cat-file', '--batch'], batch.map(k => index.get(k)).join('\n') + '\n')
      let pos = 0
      for (const k of batch) {
        const end = data.indexOf(10, pos)
        const [sha, type, size] = data.toString('ascii', pos, end).split(' ')
        if (end < 0 || sha !== index.get(k) || type !== 'blob' || !Number.isSafeInteger(Number(size)))
          throw new Error(`Git could not read ${k}`)
        pos = end + 1
        const chunk = data.subarray(pos, pos + Number(size))
        if (chunk.length !== Number(size)) throw new Error('Truncated Git blob for ' + k)
        if (!isUtf8(chunk)) issues.add(k)
        result.set(k, chunk.toString())
        pos += Number(size) + 1
      }
    }
    return result
  }
}
function manifestObject(text: string | undefined) {
  if (text === undefined) return undefined
  try {
    const value: unknown = JSON.parse(text)
    return record(value) ? value : undefined
  } catch {
    return undefined
  }
}

function touchesPackageSource(file: Patch, dir: string) {
  return !file.binary && sourceRole(file.role) && [file.oldPath, file.path].some((path) => {
    const index = path.indexOf('/src/')
    return index >= 0 && path.slice(0, index) === dir
  })
}

/**
 * Package manifests whose only JSON change between two revisions is `version`,
 * excluding packages whose sources another change still needs analyzed.
 * @param files - Patches in report order.
 * @param before - Base manifest contents by path.
 * @param after - Head manifest contents by path.
 * @returns Paths of version-only manifests.
 */
export function versionOnlyManifests(
  files: Patch[],
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
) {
  const paths = new Set<string>()
  for (const file of files) {
    if (file.binary || file.status !== 'M' || file.oldPath !== file.path || !manifest.test(file.path)) continue
    const prev = manifestObject(before.get(file.oldPath))
    const next = manifestObject(after.get(file.path))
    if (!prev || !next || typeof prev.version !== 'string' || typeof next.version !== 'string' ||
      prev.version === next.version) continue
    const left = { ...prev }
    const right = { ...next }
    delete left.version
    delete right.version
    const dir = posix.dirname(file.path)
    if (isDeepStrictEqual(left, right) && !files.some(other => other !== file && touchesPackageSource(other, dir)))
      paths.add(file.path)
  }
  return paths
}

/**
 * Select changed inputs and local modules used to follow package re-exports.
 * @param files - Patches in report order.
 * @param index - Path-to-blob index.
 * @param side - Revision to inspect.
 * @param skipped - Version-only manifests that must not expand their package sources.
 * @returns Paths to read in this revision.
 */
export function sourcePaths(
  files: Patch[],
  index: Map<string, string>,
  side: 'base' | 'head',
  skipped: ReadonlySet<string> = new Set(),
) {
  const paths = new Set<string>()
  const packages = new Set<string>()
  for (const f of files) {
    if (f.binary) continue
    const p = side === 'base' ? f.oldPath : f.path
    if (skipped.has(p)) continue
    if (sourceFile.test(p) || svgFile.test(p) || manifest.test(p) || toolArtifact(p) ||
      p === inventory || decision.test(p) || scenario.test(p)) paths.add(p)
    if (p.endsWith('/package.json')) packages.add(posix.dirname(p))
    if (sourceRole(f.role) && p.includes('/src/')) packages.add(p.slice(0, p.indexOf('/src/')))
  }
  for (const p of index.keys()) {
    if (packages.has(posix.dirname(p)) && posix.basename(p) === 'package.json') paths.add(p)
    if (
      p.includes('/src/') &&
      packages.has(p.slice(0, p.indexOf('/src/'))) &&
      sourceFile.test(p) &&
      !p.endsWith('-catalog.ts')
    )
      paths.add(p)
  }
  return paths
}
