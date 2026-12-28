/**
 * Tech and Product Approval share one Git diff. Product checks script comments and plugin
 * manifest fields in Git blobs without executing pull-request code.
 */
import { isUtf8 } from 'node:buffer'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { gitFetchEnvironment, SHA, withoutCredentials } from './blame-ownership.mjs'

// Non-JSX JS/TS files only: JSX text nodes can contain literal `//` or `/*`, so `.tsx`/`.jsx` fail closed.
const COMMENT_EXEMPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'])
const REGULAR_FILE_MODES = new Set(['100644', '100755'])
const TRIPLE_SLASH_DIRECTIVE = /^\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b/u
const REGEX_PRECEDERS = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '~', '+', '-', '*', '%', '<', '>', '^'])
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'default', 'do', 'else', 'in', 'instanceof', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await'])
const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'with'])
const MAX_MANIFEST_BYTES = 1024 * 1024
const INITIAL_FETCH_DEPTH = 150
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true })

/**
 * Validate and compile an ordered list of POSIX path globs (`*`, `?`, `**`, and leading `!` negation).
 * @param {readonly string[]} patterns Ordered glob patterns.
 * @param {string} [field] Policy field named in validation errors. Defaults to productApprovalPaths.
 * @returns {Array<{negated: boolean, segments: Array<RegExp | null>}>} Compiled matcher entries.
 */
export function compileApprovalGlobs(patterns, field = 'productApprovalPaths') {
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error(`${field} must be a non-empty array of glob patterns`)
  }
  const compiled = []
  let hasPositive = false
  for (const raw of patterns) {
    if (typeof raw !== 'string' || raw.length === 0) {
      throw new Error(`${field} entries must be non-empty strings`)
    }
    const negated = raw.startsWith('!')
    const body = negated ? raw.slice(1) : raw
    if (body.length === 0 || body.startsWith('/') || body.endsWith('/') || body.includes('//') || body.includes('\\')) {
      throw new Error(`invalid ${field} glob ${JSON.stringify(raw)}`)
    }
    if (body.includes('{') || body.includes('}') || body.includes('[') || body.includes(']')) {
      throw new Error(`unsupported glob syntax in ${field} pattern ${JSON.stringify(raw)}`)
    }
    const parts = body.split('/')
    const segments = parts.map(segment => {
      if (segment === '.' || segment === '..') {
        throw new Error(`invalid path segment in ${field} glob ${JSON.stringify(raw)}`)
      }
      if (segment === '**') return null
      if (segment.includes('**')) {
        throw new Error(`invalid globstar segment in ${field} glob ${JSON.stringify(raw)}`)
      }
      const escaped = segment
        .replace(/[.+^$()|]/gu, '\\$&')
        .replace(/\*/gu, '.*')
        .replace(/\?/gu, '.')
      // Git allows line terminators inside a path segment.
      return new RegExp(`^${escaped}$`, 'su')
    })
    if (!negated) hasPositive = true
    compiled.push({ negated, segments })
  }
  if (!hasPositive) {
    throw new Error(`${field} must include at least one positive glob pattern`)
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

/**
 * Determine whether a repository-relative path matches an ordered approval glob list.
 * Patterns apply in order: positive matches include the path and `!` patterns exclude it.
 * @param {string} path Repository-relative POSIX path.
 * @param {readonly string[] | Array<{negated: boolean, segments: Array<RegExp | null>}>} patterns Glob list or precompiled rules.
 * @returns {boolean} True when the path matches the supplied approval rules.
 */
export function isApprovalPath(path, patterns) {
  if (typeof path !== 'string' || path.length === 0 || path.startsWith('/') || path.endsWith('/')) return false
  const rules = Array.isArray(patterns) && typeof patterns[0] === 'string'
    ? compileApprovalGlobs(patterns)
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

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonemptyStringList(value) {
  return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && item.length > 0)
}

// Missing listing flags default to true only for packages that declare a bundle patch.
function productManifestFields(bytes) {
  if (!isUtf8(bytes)) return null
  let manifest
  try {
    manifest = JSON.parse(bytes.toString('utf8'))
  } catch {
    return null
  }
  if (!isObject(manifest)) return null
  const { name, description, icon, dsh } = manifest
  if ([name, description, icon].some(value => value !== undefined && typeof value !== 'string')) return null
  if (dsh !== undefined && !isObject(dsh)) return null
  const bundle = dsh?.bundle
  if (bundle === undefined) return { name, description, icon, bundle: null }
  if (!isObject(bundle)) return null
  const { patch, listedByDefault = true, platforms } = bundle
  const patches = typeof patch === 'string' ? [patch] : patch
  if (!isNonemptyStringList(patches) || typeof listedByDefault !== 'boolean') return null
  if (platforms !== undefined && !isNonemptyStringList(platforms)) return null
  return { name, description, icon, bundle: { patches, listedByDefault, platforms } }
}

function hasSameProductManifestFields(beforeBytes, afterBytes) {
  const before = productManifestFields(beforeBytes)
  return before !== null && isDeepStrictEqual(before, productManifestFields(afterBytes))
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

// Query immutable blob sizes in one batch before buffering any manifest contents.
async function comparableManifestBlobs(repoPath, candidates, git, env) {
  const oids = new Set(candidates.filter(entry => entry.manifest).flatMap(entry => [entry.oldOid, entry.newOid]))
  const comparable = new Set()
  if (oids.size === 0) return comparable
  const { stdout } = await git(repoPath, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
    env,
    input: `${[...oids].join('\n')}\n`,
  })
  for (const line of stdout.toString('utf8').trim().split('\n')) {
    const [oid, size] = line.split(' ')
    if (/^\d+$/u.test(size) && Number(size) <= MAX_MANIFEST_BYTES) comparable.add(oid)
  }
  return comparable
}

/**
 * Classify both sides of renames and all other changes since the merge base.
 * @param {string} repoPath Path to a local Git repository containing both refs.
 * @param {string} baseRef Base branch commit SHA or ref.
 * @param {string} headRef Pull-request head commit SHA or ref.
 * @param {{childEnvironment?: NodeJS.ProcessEnv, gitEnvironment?: NodeJS.ProcessEnv, git?: typeof runGit, productPatterns?: readonly string[], techPatterns?: readonly string[]}} options Product and Tech globs and Git overrides. Omitting a list skips its check.
 * @returns {Promise<{mergeBase: string, productFiles: string[], techFiles: string[]}>} Merge base and sorted matches. Skipped checks return empty arrays.
 */
export async function inspectApprovalDiff(repoPath, baseRef, headRef, options) {
  const childEnvironment = options.childEnvironment ?? withoutCredentials(process.env)
  const gitEnvironment = options.gitEnvironment ?? childEnvironment
  const git = options.git ?? runGit
  const productRules = options.productPatterns === undefined ? null : compileApprovalGlobs(options.productPatterns)
  const techRules = options.techPatterns === undefined ? null : compileApprovalGlobs(options.techPatterns, 'techApprovalPaths')
  const noLazyEnv = { ...childEnvironment, GIT_NO_LAZY_FETCH: '1' }

  const mergeBaseResult = await git(repoPath, ['merge-base', baseRef, headRef], { env: childEnvironment })
  const mergeBase = mergeBaseResult.stdout.toString('utf8').trim()
  if (!SHA.test(mergeBase)) throw new Error(`unexpected merge-base SHA ${JSON.stringify(mergeBase)}`)

  const diffResult = await git(repoPath, [
    'diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv',
    mergeBase, headRef, '--',
  ], { env: noLazyEnv })

  const fields = diffResult.stdout.toString('utf8').split('\0')
  const productFiles = []
  const techFiles = []
  const candidates = []
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const metadata = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ADMT])$/u.exec(fields[index] ?? '')
    const path = fields[index + 1]
    if (!metadata || path === undefined) {
      throw new Error(`unexpected git diff record ${JSON.stringify(fields[index])}`)
    }
    if (techRules && isApprovalPath(path, techRules)) techFiles.push(path)
    if (!productRules || !isApprovalPath(path, productRules)) continue
    const [, oldMode, newMode, oldOid, newOid, status] = metadata
    // Files named package.json under locale or Desktop sources keep their ordinary Product rules.
    const manifest = /^packages\/[^/]+\/[^/]+\/package\.json$/u.test(path)
    const regularInPlaceEdit = status === 'M'
      && oldMode === newMode
      && REGULAR_FILE_MODES.has(oldMode)
    if (!regularInPlaceEdit || (!manifest && !isCommentExemptScriptPath(path))) {
      productFiles.push(path)
    } else if (oldOid !== newOid) {
      candidates.push({ path, oldOid, newOid, manifest })
    }
  }

  if (candidates.length > 0) {
    const uniqueOids = [...new Set(candidates.flatMap(entry => [entry.oldOid, entry.newOid]))]
    await prefetchMissingBlobs(repoPath, uniqueOids, { childEnvironment, gitEnvironment, git })
    const comparable = await comparableManifestBlobs(repoPath, candidates, git, noLazyEnv)
    for (const { path, oldOid, newOid, manifest } of candidates) {
      if (manifest && (!comparable.has(oldOid) || !comparable.has(newOid))) {
        productFiles.push(path)
        continue
      }
      const [before, after] = await Promise.all([
        git(repoPath, ['cat-file', 'blob', oldOid], { env: noLazyEnv }),
        git(repoPath, ['cat-file', 'blob', newOid], { env: noLazyEnv }),
      ])
      const exemptionCheck = manifest ? hasSameProductManifestFields : isCommentOrWhitespaceOnlyScriptChange
      if (!exemptionCheck(before.stdout, after.stdout)) productFiles.push(path)
    }
  }

  productFiles.sort((left, right) => left.localeCompare(right, 'en'))
  techFiles.sort((left, right) => left.localeCompare(right, 'en'))
  return { mergeBase, productFiles, techFiles }
}

/**
 * Fetch the PR base and head into one isolated temporary bare Git repository with READ_TOKEN.
 * @param {{repository: string, number: number, headSha: string}} pull Evaluated pull request.
 * @param {(path: string, options?: object) => Promise<unknown>} api Read-only GitHub API caller.
 * @param {{token?: string, serverUrl?: string, environment?: NodeJS.ProcessEnv, git?: typeof runGit, initialDepth?: number, productPatterns?: readonly string[], techPatterns?: readonly string[]}} options Product and Tech globs and fetch overrides. Omitting a list skips its check.
 * @returns {Promise<{productFiles: string[], techFiles: string[]}>} Sorted matches. Skipped checks return empty arrays.
 */
export async function approvalScope(pull, api, options) {
  const environment = options.environment ?? process.env
  const token = options.token ?? environment.READ_TOKEN
  if (!token) throw new Error('READ_TOKEN is not set')
  const server = options.serverUrl ?? environment.GITHUB_SERVER_URL ?? 'https://github.com'
  const git = options.git ?? runGit
  const initialDepth = options.initialDepth ?? INITIAL_FETCH_DEPTH
  const childEnvironment = withoutCredentials(environment)
  const gitEnvironment = gitFetchEnvironment(childEnvironment, server, token)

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
    const { productFiles, techFiles } = await inspectApprovalDiff(tempRepo, 'refs/dsh/base', 'refs/dsh/head', {
      childEnvironment,
      gitEnvironment,
      git,
      productPatterns: options.productPatterns,
      techPatterns: options.techPatterns,
    })
    return { productFiles, techFiles }
  } finally {
    await rm(tempRepo, { recursive: true, force: true })
  }
}
