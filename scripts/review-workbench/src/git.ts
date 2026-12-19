/** A comparison reads objects from Git. No file in the working tree participates in the patch. */
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { posix } from 'node:path'
import { TextDecoder } from 'node:util'
import type { Patch, Role, Hunk } from './types.ts'

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true })
function run(dir: string, args: string[], input?: string) {
  const sensitive = /KEY|SECRET|TOKEN|PASSWORD|^GIT_(CONFIG_|DIR$|WORK_TREE$|INDEX_FILE$)/i
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !sensitive.test(key)))
  return execFileSync('git', ['--literal-pathspecs', '-C', dir, ...args], {
    input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  })
}
function common(dir: string) {
  return realpathSync(run(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).toString().trim())
}

/**
 * Assign one file group independently of semantic filters.
 * @param p - Repository-relative path.
 * @returns Primary file group.
 */
export function role(p: string): Role {
  if (p.startsWith('snapshots/') || /\/(expected|__snapshots__)\//.test(p) || p.includes('.expected.'))
    return 'output'
  if (
    /\.i18n\.yaml$|^packages\/.*\/(api|slot)-catalog\.ts$/.test(p) ||
    /^docs\/(persistence-schema\.json|(.+-)?(config|tool|persistence)-catalog\.)/.test(p) ||
    /^docs\/(event-producer-consumer\.|module-graph\.|dependency-catalog\.json)/.test(p) ||
    /^docs\/persistence-changes\/.+\.schema\.json|\/native\/protocol\.schema\.json$/.test(p) ||
    /\.generated\.|^pnpm-lock\.yaml$|\/dsh-doc\/references\/packages\.md$|\/generated-remote-stub\.ts$/.test(p)
  )
    return 'generated'
  if (
    /(^|\/)(tests?|__tests__|__fixtures__|fixtures|testdata|e2e|benchmarks|test-support)(\/|$)/.test(p) ||
    /\.(spec|test|e2e|bench)\.|(^|\/)test_[^/]+\.py$|_test\.(go|py)$/.test(p)
  )
    return 'tests'
  if (/^(packages|apps)\/.*\/SKILL\.md$/.test(p)) return 'code'
  if (/\.(md|mdx|rst|txt)$|^docs\/|^\.agents\/notes\/|\/docs\//.test(p)) return 'docs'
  if (/^(scripts|\.github|\.agents)\/|(^|\/)(tsconfig[^/]*|.*\.config)\.[^/]+$/.test(p)) return 'config'
  return /\.(?:[mc]?[jt]sx?|css|scss|vue|svelte|c|cc|h|hpp|cxx|cpp|cs|m|mm|rs|py|swift|sql|kt|java|go|rb|zig|html)$|\/locale\//.test(
    p,
  )
    ? 'code'
    : 'config'
}
function parsePatch(text: string, file: Patch) {
  const parts = text.replace(/\n$/, '').split(/^@@ /m)
  file.metadata = (parts.shift() ?? '')
    .split('\n')
    .slice(1)
    .filter(s => s && !/^(index |--- |\+\+\+ |rename (from|to) )/.test(s))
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
  if (plus !== file.additions || minus !== file.deletions)
    throw new Error(`Diff totals disagree for ${file.path}`)
}

/**
 * Enumerate edited rows with one-based source coordinates.
 * @param hunk - Original patch hunk.
 * @returns Changed lines on either side.
 */
export function* changedLines(hunk: Hunk) {
  let b = hunk.oldStart,
    t = hunk.newStart
  for (const row of hunk.lines) {
    if (row[0] === '+') yield { side: 'head' as const, line: t++, text: row.slice(1) }
    else if (row[0] === '-') yield { side: 'base' as const, line: b++, text: row.slice(1) }
    else if (row[0] === ' ') {
      b++
      t++
    }
  }
}

/** Read Git objects without checking out either revision or executing diff drivers. */
export class Repository {
  readonly dir: string
  readonly repo: string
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
    if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error('Invalid commit ID in PR metadata')
    try {
      return this.resolve(sha)
    } catch (error) {
      if (!fetch) throw new Error(`Missing Git revision ${sha}. Fetch it or pass --fetch.`, { cause: error })
    }
    this.git('fetch', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', sha)
    return this.resolve(sha)
  }
  mergeBase(base: string, head: string) {
    return this.git('merge-base', base, head).trim()
  }
  patches(base: string, head: string) {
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
    const tokens = decoder.decode(diff(['--numstat', '-z'])).split('\0')
    const statuses = decoder.decode(diff(['--name-status', '-z'])).split('\0')
    const patches: Patch[] = []
    let j = 0
    for (let i = 0; tokens[i]; i++) {
      const [a, d, ...parts] = (tokens[i] ?? '').split('\t')
      const joined = parts.join('\t')
      const oldPath = joined || tokens[++i],
        path = joined || tokens[++i]
      if (!oldPath || !path) throw new Error('Missing path in Git diff')
      const status = statuses[j++]?.[0]
      if (statuses[j++] !== oldPath || (status === 'R' && statuses[j++] !== path))
        throw new Error('Git path and status order disagree')
      if (status !== 'A' && status !== 'D' && status !== 'R' && status !== 'M' && status !== 'T')
        throw new Error('Unknown Git file status')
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
    const text = decoder.decode(diff(['--patch', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/']))
    const parts = text.split(/^diff --git /m).slice(1)
    if (parts.length !== patches.length) throw new Error('Git returned inconsistent file lists')
    patches.forEach((patch, i) =>{  parsePatch(parts[i] ?? '', patch) })
    return patches
  }
  tree(sha: string) {
    const index = new Map<string, string>()
    for (const entry of decoder.decode(run(this.dir, ['ls-tree', '-rz', '--full-tree', sha])).split('\0')) {
      if (!entry) continue
      const tab = entry.indexOf('\t')
      const [, kind, id] = entry.slice(0, tab).split(' ')
      if (kind === 'blob' && id) index.set(entry.slice(tab + 1), id)
    }
    return index
  }
  read(index: Map<string, string>, paths: Set<string>) {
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
        result.set(k, decoder.decode(data.subarray(pos, pos + Number(size))))
        pos += Number(size) + 1
      }
    }
    return result
  }
}
/**
 * Select changed inputs and local modules used to follow package re-exports.
 * @param files - Patches in report order.
 * @param index - Path-to-blob index.
 * @param side - Revision to inspect.
 * @returns Paths to read in this revision.
 */
export function sourcePaths(files: Patch[], index: Map<string, string>, side: 'base' | 'head') {
  const paths = new Set<string>()
  const packages = new Set<string>()
  for (const f of files) {
    if (f.binary) continue
    const p = side === 'base' ? f.oldPath : f.path
    if (
      /\.[cm]?[jt]sx?$|(^|\/)package\.json$/.test(p) ||
      /^docs\/(?:tool-catalog\.md|persistence-schema\.json|persistence-changes\/.+\.md)$/.test(p) ||
      /tool-schemas\.expected\.json$|protocol\.schema\.json$|^snapshots\/.+\/snapshot\.yml$/.test(p)
    )
      paths.add(p)
    if (f.role === 'code' && p.includes('/src/')) packages.add(p.slice(0, p.indexOf('/src/')))
  }
  for (const p of index.keys()) {
    if (packages.has(posix.dirname(p)) && posix.basename(p) === 'package.json') paths.add(p)
    if (
      p.includes('/src/') &&
      packages.has(p.slice(0, p.indexOf('/src/'))) &&
      /\.[cm]?[jt]sx?$/.test(p) &&
      !p.endsWith('-catalog.ts')
    )
      paths.add(p)
  }
  return paths
}
