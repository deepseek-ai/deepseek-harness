/**
 * Diff-aware Product Approver scope evaluation; PR blobs are read as data and never executed.
 * Evaluates declarative glob patterns (with `!` negations) and exempts comment-only
 * (including JSDoc) and whitespace-only in-place modifications to non-JSX JS/TS files.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'

import { gitFetchEnvironment, SHA, withoutCredentials } from './blame-ownership.mjs'

/** Default ordered path globs; equal to `productApprovalPaths` in approval-policy.json. */
export const DEFAULT_PRODUCT_APPROVAL_PATHS = Object.freeze([
  'apps/desktop/src/**/*',
  'packages/*/*/locale/**/*',
  'packages/*/*/src/**/*.js',
  'packages/*/*/src/**/*.mjs',
  'packages/*/*/src/**/*.cjs',
  'packages/*/*/src/**/*.ts',
  'packages/*/*/src/**/*.tsx',
  'packages/*/*/src/**/*.yaml',
  'packages/*/*/src/**/*.yml',
  'packages/*/*/src/**/*.svg',
  'packages/*/*/src/**/*.md',
  'packages/*/*/src/**/*.css',
  '!packages/core/**/*',
  '!packages/test-support/**/*',
  '!packages/typert/**/*',
  '!packages/experimental/exec-host*/**/*',
])
// Non-JSX JS/TS files only: JSX text nodes can contain literal `//` or `/*`, so `.tsx`/`.jsx` fail closed.
const COMMENT_EXEMPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'])
const REGULAR_FILE_MODES = new Set(['100644', '100755'])
const TRIPLE_SLASH_DIRECTIVE = /^\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b/u
const REGEX_PRECEDERS = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '~', '+', '-', '*', '%', '<', '>', '^'])
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'default', 'do', 'else', 'in', 'instanceof', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await'])
const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'with'])
const INITIAL_FETCH_DEPTH = 150
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true })

/**
 * Validate and compile an ordered list of POSIX path globs (`*`, `?`, `**`, and leading `!` negation).
 * @param {readonly string[]} patterns Ordered glob patterns.
 * @returns {Array<{negated: boolean, segments: Array<RegExp | null>}>} Compiled matcher entries.
 */
export function compileProductApprovalGlobs(patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error('productApprovalPaths must be a non-empty array of glob patterns')
  }
  const compiled = []
  let hasPositive = false
  for (const raw of patterns) {
    if (typeof raw !== 'string' || raw.length === 0) {
      throw new Error('productApprovalPaths entries must be non-empty strings')
    }
    const negated = raw.startsWith('!')
    const body = negated ? raw.slice(1) : raw
    if (body.length === 0 || body.startsWith('/') || body.endsWith('/') || body.includes('//') || body.includes('\\')) {
      throw new Error(`invalid productApprovalPaths glob ${JSON.stringify(raw)}`)
    }
    if (body.includes('{') || body.includes('}') || body.includes('[') || body.includes(']')) {
      throw new Error(`unsupported glob syntax in productApprovalPaths pattern ${JSON.stringify(raw)}`)
    }
    const parts = body.split('/')
    const segments = parts.map(segment => {
      if (segment === '.' || segment === '..') {
        throw new Error(`invalid path segment in productApprovalPaths glob ${JSON.stringify(raw)}`)
      }
      if (segment === '**') return null
      if (segment.includes('**')) {
        throw new Error(`invalid globstar segment in productApprovalPaths glob ${JSON.stringify(raw)}`)
      }
      const escaped = segment
        .replace(/[.+^$()|]/gu, '\\$&')
        .replace(/\*/gu, '.*')
        .replace(/\?/gu, '.')
      return new RegExp(`^${escaped}$`, 'u')
    })
    if (!negated) hasPositive = true
    compiled.push({ negated, segments })
  }
  if (!hasPositive) {
    throw new Error('productApprovalPaths must include at least one positive glob pattern')
  }
  return compiled
}

function matchSegments(pathSegments, patternSegments) {
  const pathLength = pathSegments.length
  const patternLength = patternSegments.length
  let current = new Array(pathLength + 1).fill(false)
  current[0] = true
  for (let patternIndex = 0; patternIndex < patternLength; patternIndex++) {
    const token = patternSegments[patternIndex]
    const next = new Array(pathLength + 1).fill(false)
    if (token === null) {
      // `**` matches zero or more whole path segments.
      let reachable = false
      for (let pathIndex = 0; pathIndex <= pathLength; pathIndex++) {
        if (current[pathIndex]) reachable = true
        next[pathIndex] = reachable
      }
    } else {
      for (let pathIndex = 0; pathIndex < pathLength; pathIndex++) {
        if (current[pathIndex] && token.test(pathSegments[pathIndex])) {
          next[pathIndex + 1] = true
        }
      }
    }
    current = next
  }
  return current[pathLength]
}

const DEFAULT_COMPILED_GLOBS = compileProductApprovalGlobs(DEFAULT_PRODUCT_APPROVAL_PATHS)

/**
 * Determine whether a repository-relative path matches the ordered Product Approval glob list.
 * Patterns apply in order: positive matches include the path and `!` patterns exclude it.
 * @param {string} path Repository-relative POSIX path.
 * @param {readonly string[] | Array<{negated: boolean, segments: Array<RegExp | null>}>} [patterns] Glob list or precompiled rules.
 * @returns {boolean} True when the path matches the Product Approver path rules.
 */
export function isProductApprovalPath(path, patterns = DEFAULT_COMPILED_GLOBS) {
  if (typeof path !== 'string' || path.length === 0 || path.startsWith('/') || path.endsWith('/')) return false
  const rules = Array.isArray(patterns) && typeof patterns[0] === 'string'
    ? compileProductApprovalGlobs(patterns)
    : patterns
  const pathSegments = path.split('/')
  let matched = false
  for (const rule of rules) {
    if (rule.negated ? matched : !matched) {
      if (matchSegments(pathSegments, rule.segments)) matched = !rule.negated
    }
  }
  return matched
}

/**
 * Determine whether a path supports fail-closed comment-only diff exemption.
 * @param {string} path Repository-relative POSIX path.
 * @returns {boolean} True for non-JSX JavaScript and TypeScript files.
 */
export function isCommentExemptScriptPath(path) {
  if (typeof path !== 'string' || path.length === 0) return false
  return COMMENT_EXEMPT_EXTENSIONS.has(posix.extname(path))
}

/**
 * Split non-JSX JavaScript/TypeScript source into code, comment, and string segments.
 * Returns null on unclosed comments, strings, templates, or regex literals so callers fail closed.
 * @param {string} source UTF-8 source text.
 * @returns {Array<{type: 'code' | 'comment' | 'multiline-comment' | 'string', text: string}> | null} Lexical segments or null.
 */
export function scanScript(source) {
  // ECMAScript treats U+2028 and U+2029 as line terminators; fail closed so comment/ASI boundaries stay exact.
  if (/[\u2028\u2029]/u.test(source)) return null
  const text = source.replace(/\r\n?/gu, '\n')
  const segments = []
  const templates = []
  const parenIsControl = []
  let code = ''
  let lastTokenKind = 'start'
  let lastNonWsChar = ''
  let lastWord = ''
  let isForAwait = false
  let index = 0

  const flush = () => {
    if (code) segments.push({ type: 'code', text: code })
    code = ''
  }

  const scanTemplate = (start) => {
    for (let at = start; at < text.length; at++) {
      if (text[at] === '\\') at++
      else if (text[at] === '`') return at + 1
      else if (text[at] === '$' && text[at + 1] === '{') return at + 2
    }
    return -1
  }

  const canStartRegex = () => {
    if (lastTokenKind === 'start' || lastTokenKind === 'control-close') return true
    if (lastTokenKind === 'value') return false
    if (REGEX_PRECEDERS.has(lastNonWsChar)) return true
    return lastWord !== '' && REGEX_KEYWORDS.has(lastWord)
  }

  while (index < text.length) {
    const char = text[index] ?? ''
    const next = text[index + 1] ?? ''

    if (char === '/' && next === '/') {
      const end = lineEnd(text, index)
      const body = text.slice(index, end)
      flush()
      if (TRIPLE_SLASH_DIRECTIVE.test(body)) {
        // Preserve triple-slash directives verbatim so whitespace inside attributes fails closed.
        segments.push({ type: 'string', text: body })
        lastTokenKind = 'code'
        lastNonWsChar = body.trimEnd().slice(-1)
        lastWord = ''
        isForAwait = false
      } else {
        segments.push({ type: 'comment', text: body })
      }
      index = end
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      if (end < 0) return null
      const body = text.slice(index, end + 2)
      flush()
      segments.push({ type: body.includes('\n') ? 'multiline-comment' : 'comment', text: body })
      index = end + 2
    } else if (char === '"' || char === "'") {
      const end = closeQuote(text, index, char)
      if (end < 0) return null
      flush()
      segments.push({ type: 'string', text: text.slice(index, end) })
      lastTokenKind = 'value'
      lastNonWsChar = char
      lastWord = ''
      isForAwait = false
      index = end
    } else if (char === '`' || (char === '}' && templates.at(-1) === 0)) {
      if (char === '}') templates.pop()
      const end = scanTemplate(index + 1)
      if (end < 0) return null
      flush()
      segments.push({ type: 'string', text: text.slice(index, end) })
      if (text[end - 1] === '{') {
        templates.push(0)
        lastTokenKind = 'start'
        lastNonWsChar = '{'
      } else {
        lastTokenKind = 'value'
        lastNonWsChar = '`'
      }
      lastWord = ''
      isForAwait = false
      index = end
    } else if (char === '/' && canStartRegex()) {
      const end = closeRegex(text, index)
      if (end < 0) return null
      flush()
      segments.push({ type: 'string', text: text.slice(index, end) })
      lastTokenKind = 'value'
      lastNonWsChar = '/'
      lastWord = ''
      isForAwait = false
      index = end
    } else if (/[A-Za-z_$]/u.test(char)) {
      let end = index + 1
      while (end < text.length && /[A-Za-z0-9_$]/u.test(text[end] ?? '')) end++
      const word = text.slice(index, end)
      const precededByDot = lastNonWsChar === '.'
      isForAwait = !precededByDot && lastWord === 'for' && word === 'await'
      lastWord = precededByDot ? '' : word
      lastTokenKind = 'code'
      lastNonWsChar = word[word.length - 1] ?? ''
      code += word
      index = end
    } else if (/[0-9]/u.test(char)) {
      let end = index + 1
      while (end < text.length && /[A-Za-z0-9_$]/u.test(text[end] ?? '')) end++
      const token = text.slice(index, end)
      lastTokenKind = 'code'
      lastNonWsChar = token[token.length - 1] ?? ''
      lastWord = ''
      isForAwait = false
      code += token
      index = end
    } else {
      if (templates.length > 0 && char === '{') templates[templates.length - 1] = (templates.at(-1) ?? 0) + 1
      if (templates.length > 0 && char === '}') templates[templates.length - 1] = (templates.at(-1) ?? 1) - 1
      if (char === '(') {
        parenIsControl.push(isForAwait || (lastWord !== '' && CONTROL_KEYWORDS.has(lastWord)))
        lastTokenKind = 'code'
        lastNonWsChar = '('
        lastWord = ''
        isForAwait = false
      } else if (char === ')') {
        const closedControl = parenIsControl.pop() ?? false
        lastTokenKind = closedControl ? 'control-close' : 'code'
        lastNonWsChar = ')'
        lastWord = ''
        isForAwait = false
      } else if (!/\s/u.test(char)) {
        lastTokenKind = 'code'
        lastNonWsChar = char
        lastWord = ''
        isForAwait = false
      }
      code += char
      index++
    }
  }

  if (templates.length > 0) return null
  flush()
  return segments
}

/**
 * Determine whether two non-JSX JS/TS blobs differ only in comments (including JSDoc) and whitespace.
 * Binary files, invalid UTF-8, and unclosed constructs fail closed (return false).
 * @param {Buffer} beforeBytes Old blob bytes.
 * @param {Buffer} afterBytes New blob bytes.
 * @returns {boolean} True only when non-comment code tokens are equivalent.
 */
export function isCommentOrWhitespaceOnlyScriptChange(beforeBytes, afterBytes) {
  if (beforeBytes.equals(afterBytes)) return true
  if (beforeBytes.includes(0) || afterBytes.includes(0)) return false
  let beforeText
  let afterText
  try {
    beforeText = UTF8_FATAL.decode(beforeBytes)
    afterText = UTF8_FATAL.decode(afterBytes)
  } catch {
    return false
  }
  const normalizedBefore = normalizeScript(beforeText)
  if (normalizedBefore === null) return false
  const normalizedAfter = normalizeScript(afterText)
  if (normalizedAfter === null) return false
  return normalizedBefore === normalizedAfter
}

function normalizeScript(source) {
  const segments = scanScript(source)
  if (segments === null) return null
  let text = ''
  for (const segment of segments) {
    if (segment.type === 'string') {
      text += `\u0001${encodeURIComponent(segment.text)}\u0002`
    } else if (segment.type === 'code') {
      text += segment.text
    } else if (segment.type === 'multiline-comment') {
      // Preserve line-terminator semantics for ASI when a block comment spans lines.
      text += '\n'
    } else if (segment.text.startsWith('/*')) {
      // Preserve token separation when a single-line block comment sits between tokens.
      text += ' '
    }
  }
  const lines = []
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/[ \t\f\v]+/gu, ' ')
    if (line.length > 0) lines.push(line)
  }
  return lines.join('\n')
}

function closeRegex(text, start) {
  let inClass = false
  for (let at = start + 1; at < text.length; at++) {
    const char = text[at]
    if (char === '\\') {
      if (at + 1 >= text.length || text[at + 1] === '\n') return -1
      at++
    } else if (char === '\n') {
      return -1
    } else if (char === '[') {
      inClass = true
    } else if (char === ']') {
      inClass = false
    } else if (char === '/' && !inClass) {
      let end = at + 1
      while (/[a-z]/u.test(text[end] ?? '')) end++
      return end
    }
  }
  return -1
}

function closeQuote(text, start, quote) {
  for (let at = start + 1; at < text.length; at++) {
    const char = text[at]
    if (char === '\\') {
      if (at + 1 >= text.length) return -1
      at++
    } else if (char === '\n') {
      return -1
    } else if (char === quote) {
      return at + 1
    }
  }
  return -1
}

function lineEnd(text, start) {
  const end = text.indexOf('\n', start)
  return end < 0 ? text.length : end
}

function runGit(cwd, args, { env, input, allowExitCodes = [0], timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['--no-replace-objects', ...args], {
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    })
    // Git may exit before consuming stdin; ignore broken-pipe writes.
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
    const stdout = []
    const stderr = []
    child.stdout.on('data', chunk => stdout.push(chunk))
    child.stderr.on('data', chunk => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code !== null && allowExitCodes.includes(code)) {
        resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) })
        return
      }
      const detail = Buffer.concat(stderr).toString('utf8').trim().split('\n').slice(-3).join(' ')
      reject(new Error(`git ${args[0] ?? ''} failed with ${code ?? signal ?? 'no exit code'}: ${detail}`))
    })
  })
}

async function prefetchMissingBlobs(repoPath, oids, { childEnvironment, gitEnvironment, git }) {
  if (oids.length === 0) return
  const check = await git(repoPath, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    env: { ...childEnvironment, GIT_NO_LAZY_FETCH: '1' },
    input: `${oids.join('\n')}\n`,
  })
  const missing = check.stdout.toString('utf8').split('\n')
    .filter(line => line.endsWith(' missing'))
    .map(line => line.slice(0, line.indexOf(' ')))
  if (missing.length === 0) return
  await git(repoPath, [
    '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'fetch.negotiationAlgorithm=noop',
    'fetch', '--no-tags', '--no-write-fetch-head', '--stdin', 'origin',
  ], {
    env: gitEnvironment,
    input: `${missing.join('\n')}\n`,
  })
}

/**
 * Inspect a local Git repository between `baseRef` and `headRef` and return Product Approver files
 * whose changes are not comment/JSDoc/whitespace-only edits in non-JSX JS/TS files.
 * @param {string} repoPath Path to a local Git repository containing both refs.
 * @param {string} baseRef Base branch commit SHA or ref.
 * @param {string} headRef Pull-request head commit SHA or ref.
 * @param {{childEnvironment?: NodeJS.ProcessEnv, gitEnvironment?: NodeJS.ProcessEnv, git?: typeof runGit, patterns?: readonly string[]}} [options] Execution environment, glob list, and runner overrides.
 * @returns {Promise<{mergeBase: string, files: string[]}>} Merge base SHA and sorted product files requiring approval.
 */
export async function inspectProductApprovalDiff(repoPath, baseRef, headRef, options = {}) {
  const childEnvironment = options.childEnvironment ?? withoutCredentials(process.env)
  const gitEnvironment = options.gitEnvironment ?? childEnvironment
  const git = options.git ?? runGit
  const compiledPatterns = options.patterns === undefined
    ? DEFAULT_COMPILED_GLOBS
    : compileProductApprovalGlobs(options.patterns)
  const noLazyEnv = { ...childEnvironment, GIT_NO_LAZY_FETCH: '1' }

  const mergeBaseResult = await git(repoPath, ['merge-base', baseRef, headRef], { env: childEnvironment })
  const mergeBase = mergeBaseResult.stdout.toString('utf8').trim()
  if (!SHA.test(mergeBase)) throw new Error(`unexpected merge-base SHA ${JSON.stringify(mergeBase)}`)

  const diffResult = await git(repoPath, [
    'diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv',
    mergeBase, headRef, '--',
  ], { env: noLazyEnv })

  const fields = diffResult.stdout.toString('utf8').split('\0')
  const requiredFiles = []
  const scriptCandidates = []
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const metadata = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ADMT])$/u.exec(fields[index] ?? '')
    const path = fields[index + 1]
    if (!metadata || path === undefined) {
      throw new Error(`unexpected git diff record ${JSON.stringify(fields[index])}`)
    }
    if (!isProductApprovalPath(path, compiledPatterns)) continue
    const [, oldMode, newMode, oldOid, newOid, status] = metadata
    const regularInPlaceEdit = status === 'M'
      && oldMode === newMode
      && REGULAR_FILE_MODES.has(oldMode)
      && isCommentExemptScriptPath(path)
    if (!regularInPlaceEdit) {
      requiredFiles.push(path)
    } else if (oldOid !== newOid) {
      scriptCandidates.push({ path, oldOid, newOid })
    }
  }

  if (scriptCandidates.length > 0) {
    const uniqueOids = [...new Set(scriptCandidates.flatMap(entry => [entry.oldOid, entry.newOid]))]
    await prefetchMissingBlobs(repoPath, uniqueOids, { childEnvironment, gitEnvironment, git })
    for (const candidate of scriptCandidates) {
      const [before, after] = await Promise.all([
        git(repoPath, ['cat-file', 'blob', candidate.oldOid], { env: noLazyEnv }),
        git(repoPath, ['cat-file', 'blob', candidate.newOid], { env: noLazyEnv }),
      ])
      if (!isCommentOrWhitespaceOnlyScriptChange(before.stdout, after.stdout)) {
        requiredFiles.push(candidate.path)
      }
    }
  }

  requiredFiles.sort((left, right) => left.localeCompare(right, 'en'))
  return { mergeBase, files: requiredFiles }
}

/**
 * Fetch the PR base and head into an isolated temporary bare Git repository with READ_TOKEN and
 * return all changed files that still require Product Approval.
 * @param {{repository: string, number: number, headSha: string}} pull Evaluated pull request.
 * @param {(path: string, options?: object) => Promise<unknown>} api Read-only GitHub API caller.
 * @param {{token?: string, serverUrl?: string, environment?: NodeJS.ProcessEnv, git?: typeof runGit, initialDepth?: number, patterns?: readonly string[]}} [options] Token, server URL, glob list, and runner overrides.
 * @returns {Promise<{files: string[]}>} Sorted files requiring Product Approval.
 */
export async function productApprovalScope(pull, api, options = {}) {
  const environment = options.environment ?? process.env
  const token = options.token ?? environment.READ_TOKEN
  if (!token) throw new Error('READ_TOKEN is not set')
  const server = options.serverUrl ?? environment.GITHUB_SERVER_URL ?? 'https://github.com'
  const git = options.git ?? runGit
  const initialDepth = options.initialDepth ?? INITIAL_FETCH_DEPTH
  const childEnvironment = withoutCredentials(environment)
  const gitEnvironment = gitFetchEnvironment(childEnvironment, server, token)
  const patterns = options.patterns

  const current = await api(`/repos/${pull.repository}/pulls/${pull.number}`)
  if (current.head?.sha !== pull.headSha || !SHA.test(pull.headSha) || typeof current.base?.ref !== 'string') {
    throw new Error('pull request changed or has no valid base branch')
  }
  const baseRef = `refs/heads/${current.base.ref}`
  await git(process.cwd(), ['check-ref-format', baseRef], { env: childEnvironment })

  const tempRepo = await mkdtemp(join(tmpdir(), 'dsh-product-approval-'))
  try {
    await git(tempRepo, ['init', '--bare', '-q'], { env: childEnvironment })
    await git(tempRepo, ['remote', 'add', 'origin', `${server}/${pull.repository}.git`], { env: childEnvironment })
    const refspecs = [`+${baseRef}:refs/dsh/base`, `+${pull.headSha}:refs/dsh/head`]
    await git(tempRepo, [
      '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
      'fetch', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', `--depth=${initialDepth}`,
      'origin', ...refspecs,
    ], { env: gitEnvironment })
    const probe = await git(tempRepo, ['merge-base', 'refs/dsh/base', 'refs/dsh/head'], {
      env: childEnvironment,
      allowExitCodes: [0, 1],
    })
    if (probe.code !== 0) {
      const shallow = await git(tempRepo, ['rev-parse', '--is-shallow-repository'], { env: childEnvironment })
      if (shallow.stdout.toString('utf8').trim() === 'true') {
        await git(tempRepo, [
          '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
          'fetch', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', '--unshallow',
          'origin', ...refspecs,
        ], { env: gitEnvironment })
      }
    }
    const { files } = await inspectProductApprovalDiff(tempRepo, 'refs/dsh/base', 'refs/dsh/head', {
      childEnvironment,
      gitEnvironment,
      git,
      patterns,
    })
    return { files }
  } finally {
    await rm(tempRepo, { recursive: true, force: true })
  }
}
