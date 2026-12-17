/**
 * Failure identity and recovery for a credentials document this build rejects.
 *
 * The module imports neither Cordis nor the provider, so an application's
 * launcher process can identify the failure and move the document aside
 * without loading the plugin that raised it.
 * @module @deepseek-ai/dsh-credentials-local/document-recovery
 */

import { lstat, rename } from 'node:fs/promises'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage, HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every machine-routable credentials document failure.
 *
 * - `CREDENTIALS_DOCUMENT_INVALID`: the document exists and this build rejects
 *   its content. The stored credentials are unreadable until a person fixes the
 *   file or moves it aside; the document is left untouched.
 * - `CREDENTIALS_DOCUMENT_RESET_FAILED`: {@link resetCredentialsDocument} could
 *   not move the document aside. The document is where it was.
 */
export const CREDENTIALS_DOCUMENT_ERROR_CODES = [
  'CREDENTIALS_DOCUMENT_INVALID',
  'CREDENTIALS_DOCUMENT_RESET_FAILED',
] as const

/** One credentials document failure code. */
export type CredentialsDocumentErrorCode = typeof CREDENTIALS_DOCUMENT_ERROR_CODES[number]

/**
 * Why a document was rejected, without any stored value.
 *
 * - `syntax`: the text is not valid YAML; the position is the first parser error.
 * - `version`: the document declares a layout version this build does not read.
 * - `entry`: one `refs` or `records` entry is not admissible. `key` is its name and is present only when the
 *   name fits the section's grammar; an entry whose name does not is identified by `line` and `column` instead.
 * - `content`: the document is valid YAML in a layout this build does not recognize.
 */
export type CredentialsDocumentIssue =
  | { readonly kind: 'syntax'; readonly line?: number; readonly column?: number }
  | { readonly kind: 'version' }
  | {
    readonly kind: 'entry'
    readonly section: 'refs' | 'records'
    readonly key?: string
    readonly line?: number
    readonly column?: number
  }
  | { readonly kind: 'content' }

/** A rejected document as it crosses a process boundary: where it is and why it was rejected. */
export interface CredentialsDocumentFailure {
  /** Absolute path of the rejected document. */
  readonly path: string
  readonly issue: CredentialsDocumentIssue
}

/** Appended to every rejection: the two ways to get a working store back. */
const RECOVERY_ADVICE = 'Fix the file, or rename it to start with no saved credentials;'
  + ' sign-ins and API keys then need to be set up again.'

/** Longest entry name carried across a process boundary; a longer one is left out. */
export const MAX_FAILURE_KEY_CHARS = 128

/**
 * What an entry name must match to be shown after a process boundary. The patterns repeat the reference
 * and record-key grammars of `@deepseek-ai/dsh-credentials`, which this module cannot import without
 * loading Cordis; a string outside them may be a secret written where a name belongs.
 */
const ENTRY_NAME_PATTERNS = {
  refs: /^[A-Za-z_][A-Za-z0-9_]*$/,
  records: /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/,
} as const

/** Longest document path accepted from another process. */
const MAX_FAILURE_PATH_CHARS = 4096

/** Typed credentials document failure; `code` is one of {@link CREDENTIALS_DOCUMENT_ERROR_CODES}. */
export class CredentialsDocumentError extends HarnessError {
  override readonly code: CredentialsDocumentErrorCode
  /** Absolute path of the document. */
  readonly path: string
  /** The rejection reason; present exactly when `code` is `CREDENTIALS_DOCUMENT_INVALID`. */
  readonly issue: CredentialsDocumentIssue | undefined

  constructor(
    message: string,
    code: CredentialsDocumentErrorCode,
    details: { path: string; issue?: CredentialsDocumentIssue },
    options?: ErrorOptions,
  ) {
    super(message, code, options)
    this.name = 'CredentialsDocumentError'
    this.code = code
    this.path = details.path
    this.issue = details.issue
  }
}

/**
 * Build the rejection for a document this build cannot read. The caller keeps
 * document text out of `issue` and `description` unless it is an admitted
 * reference name or record key.
 * @param path - absolute path of the document.
 * @param issue - the rejection reason.
 * @param description - what is wrong, in English, ending without recovery advice.
 * @param cause - the lower-level validation error, when another package raised it.
 * @returns the error to throw; its message ends with the recovery advice.
 */
export function invalidCredentialsDocument(
  path: string,
  issue: CredentialsDocumentIssue,
  description: string,
  cause?: unknown,
): CredentialsDocumentError {
  return new CredentialsDocumentError(
    `${description}\n${RECOVERY_ADVICE}`,
    'CREDENTIALS_DOCUMENT_INVALID',
    { path, issue },
    cause === undefined ? undefined : { cause },
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPosition(value: unknown): value is number | undefined {
  return value === undefined || (Number.isSafeInteger(value) && (value as number) > 0)
}

function parseIssue(value: unknown): CredentialsDocumentIssue | undefined {
  if (!isRecord(value)) return undefined
  switch (value['kind']) {
    case 'syntax': {
      const { line, column } = value
      if (!isPosition(line) || !isPosition(column)) return undefined
      return { kind: 'syntax', ...line === undefined ? {} : { line }, ...column === undefined ? {} : { column } }
    }
    case 'version':
      return { kind: 'version' }
    case 'entry': {
      const { section, key, line, column } = value
      if ((section !== 'refs' && section !== 'records') || !isPosition(line) || !isPosition(column)) return undefined
      const named = typeof key === 'string' && key.length <= MAX_FAILURE_KEY_CHARS && ENTRY_NAME_PATTERNS[section].test(key)
      return {
        kind: 'entry', section,
        ...named ? { key } : {}, ...line === undefined ? {} : { line }, ...column === undefined ? {} : { column },
      }
    }
    case 'content':
      return { kind: 'content' }
    default:
      return undefined
  }
}

/**
 * Validate a {@link CredentialsDocumentFailure} received from another process.
 * @param value - the received value.
 * @returns the failure with only its declared fields, or `undefined` when the value is not one.
 *   An entry name that is too long or outside its section's grammar is left out.
 */
export function parseCredentialsDocumentFailure(value: unknown): CredentialsDocumentFailure | undefined {
  if (!isRecord(value)) return undefined
  const { path } = value
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_FAILURE_PATH_CHARS) return undefined
  const issue = parseIssue(value['issue'])
  return issue === undefined ? undefined : { path, issue }
}

/**
 * Find a rejected credentials document among an error's causes and aggregated
 * errors. The error is matched by `name` and `code` rather than by class: the
 * provider that raised it may be loaded from another copy of this package.
 * @param error - a startup failure or any error wrapping one.
 * @returns the first rejected document found, as {@link parseCredentialsDocumentFailure} admits it.
 */
export function credentialsDocumentFailureOf(error: unknown): CredentialsDocumentFailure | undefined {
  const seen = new Set<Error>()
  function visit(value: unknown): CredentialsDocumentFailure | undefined {
    if (!(value instanceof Error) || seen.has(value)) return undefined
    seen.add(value)
    if (value.name === 'CredentialsDocumentError' && 'code' in value && value.code === 'CREDENTIALS_DOCUMENT_INVALID') {
      const failure = parseCredentialsDocumentFailure({
        path: 'path' in value ? value.path : undefined,
        issue: 'issue' in value ? value.issue : undefined,
      })
      if (failure !== undefined) return failure
    }
    const nested = visit(value.cause)
    if (nested !== undefined) return nested
    if (value instanceof AggregateError) {
      for (const item of value.errors as unknown[]) {
        const found = visit(item)
        if (found !== undefined) return found
      }
    }
    return undefined
  }
  return visit(error)
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Move a credentials document aside so the next start finds an empty store.
 * The document is renamed in its directory under the document's writer lock;
 * its content and permission bits are unchanged and nothing is deleted. The
 * caller must have stopped the provider that reads the document: a running
 * provider would publish the empty store at once.
 * @param path - absolute path of the document.
 * @returns the backup path, `<path>.bak-<Unix milliseconds>` with an ordinal suffix on collision, or `undefined` when no document exists.
 * @throws {CredentialsDocumentError} `CREDENTIALS_DOCUMENT_RESET_FAILED` when the document could not be moved; it is still at `path`.
 */
export async function resetCredentialsDocument(path: string): Promise<string | undefined> {
  try {
    return await withFileLock(path, async () => {
      if (!await exists(path)) return undefined
      const base = `${path}.bak-${String(Date.now())}`
      let backup = base
      // The writer lock keeps every provider from creating the chosen name before the rename.
      for (let ordinal = 1; await exists(backup); ordinal++) backup = `${base}-${String(ordinal)}`
      await rename(path, backup)
      return backup
    })
  } catch (error) {
    throw new CredentialsDocumentError(
      `credentials-local: could not move ${path} aside: ${errorMessage(error)}`,
      'CREDENTIALS_DOCUMENT_RESET_FAILED',
      { path },
      { cause: error },
    )
  }
}
