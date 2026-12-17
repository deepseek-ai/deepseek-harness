/**
 * File-backed credentials provider over `$DSH_HOME/.credentials.yaml`, layered
 * over the environment in this precedence order:
 *
 * ```text
 * $DSH_HOME/.credentials.yaml        (provider-managed, written by set/unset)
 * > inherited process environment    (fallback; this provider never writes it)
 * > <invocation cwd>/.env            (fallback; this provider never writes it)
 * > $DSH_HOME/.env                   (fallback; this provider never writes it)
 * ```
 *
 * The managed store wins because a credential the user explicitly saved in
 * the product must take effect consistently for every provider. The launch
 * environment, CI secrets included, applies only while the file stores no
 * value for the reference. See
 * `.agents/notes/implemented/architecture/2026-10-09-stored-credential-precedence.md`.
 *
 * The invoking project may supply a key, because the product trusts the
 * project it is launched in. It ranks below the managed store, so a key stored
 * through the Models page is never displaced by one a checkout happens to carry.
 *
 * The file is the provider-managed writable source: every write re-reads the
 * document under a cross-process writer lock before patching only its own key
 * — comments and the formatting of every untouched entry survive — external
 * edits hot-publish through the seam, and each reload replaces the snapshot
 * wholesale so a deleted entry never lingers in memory.
 *
 * The document holds credentials, which is why `refs` is a strict
 * `CredentialRef`-to-string mapping rather than a dotenv file; a foreign
 * top-level key another tool wrote is kept but resolves nothing: a store the
 * Harness owns and never materializes into the environment cannot also serve
 * as the user's environment layer; a store that doubled as the environment
 * layer would shadow non-secret entries behind its precedence, making them
 * silently unreachable.
 * @module @deepseek-ai/dsh-credentials-local
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { watch as chokidarWatch } from 'chokidar'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Document, isAlias, isMap, isNode, isScalar, LineCounter, parseDocument, type YAMLError } from 'yaml'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { canonicalizeWatchPath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { errorMessage } from '@deepseek-ai/dsh-error'
import {
  CredentialProvider, credentialRef, isCredentialKeySegment, isCredentialRefName, parseCredentialKey,
} from '@deepseek-ai/dsh-credentials'
import type {
  ApiKeyRecord,
  CredentialInfo,
  CredentialKey,
  CredentialRecord,
  CredentialRecordEntry,
  CredentialRecordInfo,
  CredentialRef,
  ResolvedCredential,
} from '@deepseek-ai/dsh-credentials'
import type { LaunchEnvironmentEntry } from '@deepseek-ai/dsh-launch-environment'
import { invalidCredentialsDocument, type CredentialsDocumentError } from './document-recovery.ts'

/** Basename of the credentials document inside the harness home. */
export const CREDENTIALS_FILENAME = '.credentials.yaml'

/** Plugin config: file location and hot-reload behavior. */
export interface Config {
  /** Credentials document path; defaults to `.credentials.yaml` under the harness home. */
  path?: string
  /** Harness home used when `path` is omitted; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
  /** Watch the document and hot-publish external edits; defaults to true. */
  watch?: boolean
  /** Watcher write-settle window in milliseconds; defaults to 100. */
  debounceMs?: number
}

/** Fully resolved provider parameters; defaulting happens here, never inline. */
interface ResolvedSpec {
  filename: string
  watch: boolean
  debounceMs: number
}

/**
 * Resolve the runtime spec from plugin config: an explicit `path` wins,
 * otherwise the document lives at `<harness home>/.credentials.yaml`.
 * @param config - raw plugin config.
 * @returns the resolved file location and watch behavior.
 */
export function resolveSpec(config: Config): ResolvedSpec {
  return {
    filename: resolve(config.path ?? join(resolveDshHome(config.dshHome), CREDENTIALS_FILENAME)),
    watch: config.watch ?? true,
    debounceMs: config.debounceMs ?? 100,
  }
}

/** Permission bits outside the owner; a credentials document must have none of them. */
const GROUP_OTHER_BITS = 0o077

/**
 * How long a record write waits for the cross-process writer lock. A record
 * mutation runs its caller's decision while holding the lock, and for the
 * operation this half exists to serve — an owner refreshing an expired token —
 * that decision includes a network round trip. The file-work default would
 * fail every other writer of this document for its duration. A contender's
 * wait is sized by the longest holder it can meet, and refs and records share
 * one file and one lock, so every writer of this document — reference writes
 * and record deletes included — waits this long, not only the mutation that
 * holds it. Like the retry cadence in `dsh-atomic-write`, this is a
 * robustness bound of the write protocol rather than a deployment choice: it
 * is sized by what a provider request costs, which no deployment varies.
 */
const DOCUMENT_LOCK_WAIT_MS = 30_000

/**
 * Reject a credentials document other OS users can read, before its contents
 * are read at all. The provider creates and replaces the file at `0600`, but a
 * hand-written or externally generated one carries whatever umask produced it,
 * and silently serving secrets out of a world-readable file would make the
 * mode the provider promises meaningless.
 *
 * POSIX only: Windows has no mode to inspect — its ACLs are not expressible
 * here — so the check is skipped rather than faked, and the file's protection
 * there is whatever the create and replace APIs express.
 * @param filename - absolute path of the document.
 * @throws when the path hierarchy is invalid or the file exists with group or other permission bits set.
 */
async function assertOwnerOnly(filename: string): Promise<void> {
  let mode: number
  try {
    mode = (await stat(filename)).mode
  } catch (error) {
    if (!isENOENT(error)) throw error
    await canonicalizeWatchPath(filename)
    return
  }
  /* v8 ignore next -- POSIX coverage cannot take the Windows peer; native Windows coverage does. */
  if (process.platform === 'win32') return
  /* v8 ignore start -- Windows has no POSIX mode enforcement; POSIX behavior tests enforce this peer. */
  const offending = mode & GROUP_OTHER_BITS
  if (offending === 0) return
  throw new Error(
    `credentials-local: ${filename} is readable beyond its owner (mode ${(mode & 0o777).toString(8)});`
    + ` run "chmod 600 ${filename}" before starting again`,
  )
  /* v8 ignore stop */
}

/** Whether a filesystem error means absence; every non-ENOENT failure must surface. */
function isENOENT(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/**
 * Describe one YAML parse failure without quoting the source. The parser's own
 * message embeds the offending line, which here holds a secret.
 * @param error - the parser's error.
 * @returns the error code with its line and column.
 */
function describeYamlError(error: YAMLError): string {
  const at = error.linePos?.[0]
  /* v8 ignore next -- `prettyErrors` populates linePos on every error; the guard answers its optional type */
  const where = at === undefined ? '' : ` at line ${String(at.line)}, column ${String(at.col)}`
  return `${error.code}${where}`
}

/** The document layout this build reads and writes. */
export const DOCUMENT_VERSION = 1

/** One parsed credentials document: the two key spaces it stores, keyed as written, plus the top-level keys it does not read. */
export interface CredentialsDocument {
  /** Reference entries, keyed by {@link CredentialRef}. */
  refs: Map<string, string>
  /** Stored records, keyed by {@link CredentialKey}. */
  records: Map<string, CredentialRecord>
  /** Top-level keys this build does not read; they stay on disk and resolve nothing. */
  ignoredKeys: string[]
}

/** Line and column of an entry's name in the document text. */
interface KeyPosition {
  line: number
  column: number
}

/**
 * Finds the name `name` among the keys of the mapping at `path`. The result is
 * `undefined` when the tree has no such key to point at, as under a section
 * written as an alias.
 */
type KeyLocator = (path: readonly string[], name: string) => KeyPosition | undefined

/** Message fragment for a located name; empty when the name could not be located. */
function at(position: KeyPosition | undefined): string {
  return position === undefined ? '' : ` at line ${String(position.line)}, column ${String(position.column)}`
}

/**
 * Parse one credentials document. Inside `refs` and `records` everything is
 * rejected rather than skipped — a key that is not addressable, a wrong-typed
 * value, an unknown record tag or field — because a silently ignored entry
 * reads as "the credential I stored has no effect"; an unversioned root is
 * rejected too. An unknown top-level key is returned in `ignoredKeys` for the
 * caller to report, so a foreign entry another tool wrote does not stop boot.
 * Duplicate keys surface as parser errors. An empty document is an empty store
 * and needs no version.
 * @param text - the document's text.
 * @param filename - absolute path, quoted in errors.
 * @returns the parsed references, records, and ignored top-level keys.
 * @throws {CredentialsDocumentError} `CREDENTIALS_DOCUMENT_INVALID` for every rejection;
 *   `issue` classifies it. The message and `issue` repeat document text only when it is an admitted
 *   reference name or record key; every other fault is described by its position.
 */
export function parseCredentialsDocument(text: string, filename: string): CredentialsDocument {
  // `prettyErrors` is on only for `linePos`; `error.message` is never used,
  // because the parser quotes the offending source line and in this document
  // that line is a secret. Only the code and position leave this function, and
  // the same rule governs every other diagnostic here: text from the document
  // is printed only after it passed the grammar that makes it a name. Anything
  // else is described by its position, because an alias or a swapped key and
  // value can put a secret where a name, a version, or a tag is expected.
  const lineCounter = new LineCounter()
  const document = parseDocument(text, { prettyErrors: true, uniqueKeys: true, lineCounter })
  if (document.errors.length > 0) {
    const at = document.errors[0]?.linePos?.[0]
    /* v8 ignore next -- `prettyErrors` populates linePos on every error; the guard answers its optional type */
    const position = at === undefined ? {} : { line: at.line, column: at.col }
    throw invalidCredentialsDocument(
      filename,
      { kind: 'syntax', ...position },
      `credentials-local: invalid document at ${filename}: ${document.errors.map(describeYamlError).join('; ')}`,
    )
  }
  let root: unknown
  try {
    root = document.toJS() ?? {}
  } catch {
    // The parser accepts an alias whose anchor is missing and fails only when the tree is read. Its
    // message repeats the alias name, and a value that starts with `*`, written unquoted, is such an
    // alias; neither the message nor the error is kept.
    throw invalidCredentialsDocument(
      filename,
      { kind: 'content' },
      `credentials-local: ${filename} holds YAML aliases that cannot be resolved`,
    )
  }
  if (typeof root !== 'object' || root === null || Array.isArray(root)) {
    throw invalidCredentialsDocument(filename, { kind: 'content' }, `credentials-local: ${filename} must be a mapping`)
  }
  const fields = root as Record<string, unknown>
  const keys = Object.keys(fields)
  // An empty (or comment-only) document is the empty store and needs no
  // version: there is nothing in it a later layout could have meant.
  if (keys.length === 0) return { refs: new Map(), records: new Map(), ignoredKeys: [] }
  if (!('version' in fields)) {
    throw invalidCredentialsDocument(
      filename,
      { kind: 'content' },
      `credentials-local: ${filename} uses the pre-release flat layout. Add \`version: ${DOCUMENT_VERSION}\``
      + ` and nest the existing ${keys.length} ${keys.length === 1 ? 'entry' : 'entries'} under \`refs:\`.`
      + ' No values need to change.',
    )
  }
  const declared = fields['version']
  if (declared !== DOCUMENT_VERSION) {
    // Only a small integer is a layout version; any other value may be a secret an alias points at.
    const shown = typeof declared === 'number' && Number.isInteger(declared) && declared >= 0 && declared < 1000
      ? `version ${String(declared)}`
      : 'a version this build does not recognize'
    throw invalidCredentialsDocument(
      filename,
      { kind: 'version' },
      `credentials-local: ${filename} declares ${shown}; this build reads version ${DOCUMENT_VERSION}`,
    )
  }
  const keyText = (key: unknown): string | undefined => {
    const resolved = isAlias(key) ? key.resolve(document) : key
    return isScalar(resolved) ? String(resolved.value) : undefined
  }
  const locate: KeyLocator = (path, name) => {
    const node: unknown = document.getIn(path, true)
    const key: unknown = isMap(node) ? node.items.find(item => keyText(item.key) === name)?.key : undefined
    /* v8 ignore next -- a key the parser produced is a node with a source range; the guards answer their optional types */
    if (!isNode(key) || key.range === null || key.range === undefined) return undefined
    const { line, col } = lineCounter.linePos(key.range[0])
    return { line, column: col }
  }
  return {
    refs: parseRefs(fields['refs'], filename, locate),
    records: parseRecords(fields['records'], filename, locate),
    ignoredKeys: keys.filter(key => key !== 'version' && key !== 'refs' && key !== 'records'),
  }
}

/**
 * Render the version-1 layout for a pre-release flat document, or `undefined`
 * for anything else. The flat layout is recognized exactly — a non-empty
 * top-level mapping of addressable reference names to non-empty string
 * scalars, with no `version` key and no document directives — and the rewrite
 * nests the original lines verbatim under `refs:` at two spaces' indent, so
 * comments, blank lines, and each value's spelling survive byte for byte.
 * Anything the recognizer declines keeps {@link parseCredentialsDocument}'s
 * loud rejection: a document this build cannot prove it understands is never
 * rewritten. Remove with the pre-release stance at the first tagged release.
 * @param text - the document's text.
 * @returns the migrated text, or `undefined` when the text is not the recognized flat layout.
 */
export function renderFlatLayoutMigration(text: string): string | undefined {
  const document = parseDocument(text, { prettyErrors: true, uniqueKeys: true })
  if (document.errors.length > 0) return undefined
  const flat = document.contents
  if (!isMap(flat) || flat.items.length === 0) return undefined
  for (const line of text.split('\n')) {
    // A directive or document marker would not survive being indented into
    // the `refs:` block; no shipped writer ever emitted one here.
    if (/^(%|---|\.\.\.)/.test(line)) return undefined
  }
  for (const pair of flat.items) {
    if (!isScalar(pair.key) || typeof pair.key.value !== 'string' || pair.key.value === 'version') return undefined
    try {
      credentialRef(pair.key.value)
    } catch {
      // Only credentialRef's rejection of a non-POSIX name lands here; the
      // flat reader refused such a key too, so this is not the recognized
      // layout and the loud rejection stands.
      return undefined
    }
    if (!isScalar(pair.value) || typeof pair.value.value !== 'string' || pair.value.value.length === 0) return undefined
  }
  const body = text.split('\n').map(line => (line.length === 0 ? line : `  ${line}`)).join('\n')
  return `version: ${DOCUMENT_VERSION}\nrefs:\n${body}${text.endsWith('\n') ? '' : '\n'}`
}

/**
 * Reject one `refs` or `records` entry whose name passed its grammar.
 * @param filename - absolute path of the document.
 * @param section - the section holding the entry.
 * @param key - the entry's name, already admitted as a reference name or a record key.
 * @param description - what is wrong; repeats no text from the document other than admitted names.
 * @param cause - the validation error another function raised, when its message repeats nothing from the document.
 * @returns the rejection to throw.
 */
function invalidEntry(
  filename: string,
  section: 'refs' | 'records',
  key: string,
  description: string,
  cause?: unknown,
): CredentialsDocumentError {
  return invalidCredentialsDocument(filename, { kind: 'entry', section, key }, description, cause)
}

/**
 * Reject a `refs` or `records` entry whose name is outside its grammar. The
 * name is located, never repeated: it may be a secret.
 * @param filename - absolute path of the document.
 * @param section - the section holding the entry.
 * @param position - where the name is, when the tree has it.
 * @param requirement - what a name in this section must be.
 * @returns the rejection to throw.
 */
function invalidEntryName(
  filename: string,
  section: 'refs' | 'records',
  position: KeyPosition | undefined,
  requirement: string,
): CredentialsDocumentError {
  return invalidCredentialsDocument(
    filename,
    { kind: 'entry', section, ...position },
    `credentials-local: an entry under "${section}" in ${filename}${at(position)} has a name that is not ${requirement}`,
  )
}

/** Whether a stored string is a `<scope>/<id>` record key, without the throwing brand that repeats it. */
function isRecordKey(value: string): boolean {
  const segments = value.split('/')
  return segments.length === 2 && segments.every(isCredentialKeySegment)
}

/** Admit a `refs` section: POSIX-identifier keys over non-empty string values. */
function parseRefs(section: unknown, filename: string, locate: KeyLocator): Map<string, string> {
  const entries = new Map<string, string>()
  for (const [key, value] of Object.entries(asSection(section, 'refs', filename))) {
    // A stored reference must be a POSIX identifier to be addressable through
    // the seam.
    if (!isCredentialRefName(key)) {
      throw invalidEntryName(filename, 'refs', locate(['refs'], key),
        'a credential reference (letters, digits, and underscores, not starting with a digit)')
    }
    // The key name is quoted, never the value: a wrong-typed entry is still a
    // secret the user meant to store.
    if (typeof value !== 'string') {
      throw invalidEntry(filename, 'refs', key, `credentials-local: the value for "${key}" in ${filename} must be a string`)
    }
    if (value.length === 0) {
      throw invalidEntry(filename, 'refs', key, `credentials-local: the value for "${key}" in ${filename} is empty; remove the key instead`)
    }
    entries.set(key, value)
  }
  return entries
}

/** Admit a `records` section: `<scope>/<id>` keys over tagged record mappings. */
function parseRecords(section: unknown, filename: string, locate: KeyLocator): Map<string, CredentialRecord> {
  const entries = new Map<string, CredentialRecord>()
  for (const [key, value] of Object.entries(asSection(section, 'records', filename))) {
    if (!isRecordKey(key)) {
      throw invalidEntryName(filename, 'records', locate(['records'], key),
        'of the form "<scope>/<id>" (lowercase letters, digits, and hyphens in each part)')
    }
    entries.set(key, parseRecord(key, value, filename, locate))
  }
  return entries
}

/**
 * Refuse an api-key record the read path could not admit, before it is
 * rendered: an empty key, an env name outside the reference grammar, or an
 * empty env value would persist a document `parseRecord` rejects at the next
 * boot — a durable-boundary write is validated where it is written.
 * @param key - the record's credential key, for the failure message.
 * @param record - the api-key record a mutation returned.
 */
function assertStorableApiKey(key: CredentialKey, record: ApiKeyRecord): void {
  if (record.key !== undefined && record.key.length === 0) {
    throw new TypeError(`credentials-local: record "${key}" has an empty key; omit the field instead`)
  }
  for (const [name, value] of Object.entries(record.env ?? {})) {
    credentialRef(name)
    if (value.length === 0) {
      throw new TypeError(`credentials-local: record "${key}" env "${name}" must be a non-empty string`)
    }
  }
}

/** One section of the document as a plain mapping; absent and null both mean empty. */
function asSection(section: unknown, name: string, filename: string): Record<string, unknown> {
  if (section === undefined || section === null) return {}
  if (typeof section !== 'object' || Array.isArray(section)) {
    throw invalidCredentialsDocument(filename, { kind: 'content' }, `credentials-local: "${name}" in ${filename} must be a mapping`)
  }
  return section as Record<string, unknown>
}

/** Admit one record entry, rejecting an unknown tag or field rather than dropping it. */
function parseRecord(key: string, value: unknown, filename: string, locate: KeyLocator): CredentialRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidEntry(filename, 'records', key, `credentials-local: record "${key}" in ${filename} must be a mapping`)
  }
  const fields = value as Record<string, unknown>
  const kind = fields['kind']
  if (kind === 'api-key') {
    assertFields(key, fields, ['kind', 'key', 'env'], filename, locate)
    const apiKey = fields['key']
    if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey.length === 0)) {
      throw invalidEntry(filename, 'records', key, `credentials-local: record "${key}" in ${filename} has a non-string or empty key`)
    }
    const env = parseRecordEnv(key, fields['env'], filename, locate)
    return {
      kind: 'api-key',
      ...apiKey === undefined ? {} : { key: apiKey },
      ...env === undefined ? {} : { env },
    }
  }
  if (kind === 'grant') {
    assertFields(key, fields, ['kind', 'payload'], filename, locate)
    if (!('payload' in fields)) {
      throw invalidEntry(filename, 'records', key, `credentials-local: record "${key}" in ${filename} has no payload`)
    }
    try {
      assertJsonValue(`record "${key}" payload in ${filename}`, fields['payload'], new Set())
    } catch (error) {
      throw invalidEntry(filename, 'records', key, errorMessage(error), error)
    }
    return { kind: 'grant', payload: fields['payload'] }
  }
  if (kind === undefined) {
    throw invalidEntry(filename, 'records', key, `credentials-local: record "${key}" in ${filename} has no kind`)
  }
  throw invalidEntry(
    filename, 'records', key,
    `credentials-local: record "${key}" in ${filename} has an unknown kind; expected "api-key" or "grant"`,
  )
}

/** Reject a field the tag does not define, so a typo is not silently dropped. */
function assertFields(
  key: string,
  fields: Record<string, unknown>,
  allowed: string[],
  filename: string,
  locate: KeyLocator,
): void {
  for (const field of Object.keys(fields)) {
    if (!allowed.includes(field)) {
      throw invalidEntry(
        filename, 'records', key,
        `credentials-local: record "${key}" in ${filename} has an unknown field${at(locate(['records', key], field))};`
        + ` allowed fields: ${allowed.join(', ')}`,
      )
    }
  }
}

/** Admit an api-key record's provider environment: POSIX names over non-empty strings. */
function parseRecordEnv(key: string, env: unknown, filename: string, locate: KeyLocator): Record<string, string> | undefined {
  if (env === undefined) return undefined
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    throw invalidEntry(filename, 'records', key, `credentials-local: record "${key}" in ${filename} has a non-mapping env`)
  }
  const parsed: Record<string, string> = {}
  for (const [name, value] of Object.entries(env as Record<string, unknown>)) {
    if (!isCredentialRefName(name)) {
      throw invalidEntry(
        filename, 'records', key,
        `credentials-local: record "${key}" in ${filename} has an env name${at(locate(['records', key, 'env'], name))}`
        + ' that is not an environment variable name',
      )
    }
    if (typeof value !== 'string' || value.length === 0) {
      throw invalidEntry(
        filename, 'records', key,
        `credentials-local: record "${key}" env "${name}" in ${filename} must be a non-empty string`,
      )
    }
    parsed[name] = value
  }
  return parsed
}

/**
 * Reject a payload that cannot survive a JSON round trip, on the way in and on
 * the way out. The seam promises owners their payload comes back exactly as
 * written, and both directions can break that: a document may spell `.inf` or
 * an alias cycle, and an owner may hand over a `Date`, a class instance, or a
 * `bigint` that this document has no faithful spelling for. Neither the value
 * nor any nested value is quoted in a diagnostic.
 * @param where - the subject named in a diagnostic, already free of any value.
 * @param value - the payload or nested value to admit.
 * @param seen - objects on the current path, for cycle detection.
 * @throws TypeError naming `where` when the value cannot round-trip.
 */
function assertJsonValue(where: string, value: unknown, seen: Set<object>): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return
    throw new TypeError(`credentials-local: ${where} holds a non-finite number`)
  }
  if (typeof value === 'object') {
    if (seen.has(value)) throw new TypeError(`credentials-local: ${where} is cyclic`)
    if (Object.getPrototypeOf(value) === Object.prototype || Array.isArray(value)) {
      seen.add(value)
      for (const nested of Object.values(value)) assertJsonValue(where, nested, seen)
      seen.delete(value)
      return
    }
  }
  throw new TypeError(`credentials-local: ${where} holds a value JSON cannot represent`)
}

/**
 * The comment-preserving mutable tree one edit renders from. Editing the
 * parsed document rather than rebuilding it keeps comments and the formatting
 * of every untouched entry; an absent document starts a fresh one.
 * @param text - the current document text, `undefined` while the file is absent.
 * @returns the tree to edit, carrying this build's version stamp.
 */
function mutableDocument(text: string | undefined): Document {
  // `text` only ever caches content that parsed successfully, so this re-parse
  // for the mutable comment-preserving tree cannot fail. `intAsBigInt` keeps an
  // integer beyond 2^53 in a foreign top-level entry exact when re-serialized.
  const document = text === undefined ? new Document({}) : parseDocument(text, { intAsBigInt: true })
  // Stamped on every edit so a document this provider creates is readable by
  // the same parser that admitted the one it edits; an existing stamp is
  // rewritten to the identical value.
  document.setIn(['version'], DOCUMENT_VERSION)
  return document
}

/**
 * Render the next document text with one reference set or deleted.
 * @param text - the current document text, `undefined` while the file is absent.
 * @param ref - the reference to write.
 * @param value - the new value, or `undefined` to delete the key.
 * @returns the text to persist.
 */
function renderRef(text: string | undefined, ref: CredentialRef, value: string | undefined): string {
  const document = mutableDocument(text)
  if (value === undefined) deleteSectionEntry(document, 'refs', ref)
  else document.setIn(['refs', ref], value)
  return document.toString()
}

/**
 * Render the next document text with one record written or deleted. The record
 * node is replaced wholesale rather than edited field by field: records are
 * machine-written, so there is no hand formatting inside one to preserve.
 * @param text - the current document text, `undefined` while the file is absent.
 * @param key - the record to write.
 * @param record - the new record, or `undefined` to delete it.
 * @returns the text to persist.
 */
function renderRecord(text: string | undefined, key: CredentialKey, record: CredentialRecord | undefined): string {
  const document = mutableDocument(text)
  if (record === undefined) deleteSectionEntry(document, 'records', key)
  else document.setIn(['records', key], record)
  return document.toString()
}

/**
 * Remove one entry from a section, taking its annotation with it. A comment
 * block written above a section's first entry annotates that entry, but the
 * parser attaches it to the section's map rather than to the pair — leaving it
 * behind would move it onto whichever entry became first, which reads as an
 * annotation of a credential nobody wrote it for.
 * @param document - the mutable tree being edited.
 * @param section - the section holding the entry.
 * @param key - the entry to remove.
 */
function deleteSectionEntry(document: Document, section: 'refs' | 'records', key: string): void {
  const map: unknown = document.get(section, true)
  /* v8 ignore next -- both callers render a delete only for an entry they just
     found in the parsed snapshot, so the section it lives in is always a map;
     the guard is what narrows `get`'s `unknown`. */
  if (isMap(map)) {
    const first = map.items[0]
    /* v8 ignore next -- a map that holds the entry has a first item, and the
       parser admits only scalar keys, so only the identity test can be false. */
    if (first !== undefined && isScalar(first.key) && first.key.value === key) {
      map.commentBefore = null
    }
  }
  document.deleteIn([section, key])
}

/**
 * Structural equality over two admitted JSON values. Records reach this after
 * {@link assertJsonValue}, so the walk meets only JSON shapes; key order is
 * ignored because an external editor may reorder a record's fields without
 * changing what it stores.
 * @param left - one value.
 * @param right - the other value.
 * @returns whether the two carry the same JSON content.
 */
function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(key => key in right
    && sameJsonValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
}

/**
 * Keep the provider identifier and five leading/four trailing key code points
 * only when at least eight key code points stay hidden; otherwise mask all.
 * @param value - stored credential, with an optional identifier ending at the first hyphen or underscore.
 * @returns a same-length code-point preview without the full credential.
 */
function maskCredential(value: string): string {
  const chars = Array.from(value)
  const providerEnd = chars.findIndex(char => char === '-' || char === '_') + 1
  const hidden = chars.length - providerEnd - 5 - 4
  return hidden < 8 ? '•'.repeat(chars.length)
    : `${chars.slice(0, providerEnd + 5).join('')}${'•'.repeat(hidden)}${chars.slice(-4).join('')}`
}

/** File-backed credentials provider (`$DSH_HOME/.credentials.yaml`). */
export class LocalCredentialProvider extends CredentialProvider {
  static Config: z<Config> = z.object({
    path: z.string(),
    dshHome: z.string(),
    watch: z.boolean().default(true),
    debounceMs: z.number().min(0).default(100),
  })

  private readonly spec: ResolvedSpec
  /**
   * Raw text of the last read or persisted document; `undefined` while the
   * file is absent. Watcher events whose content equals this cache are no-ops,
   * which is also the self-write suppression.
   */
  private text: string | undefined
  /** Parsed reference snapshot; replaced wholesale on every reload. */
  private values = new Map<string, string>()
  /** Parsed record snapshot; replaced wholesale on every reload. */
  private records = new Map<string, CredentialRecord>()
  /**
   * Single exclusive operation chain: watcher reloads and line edits run one
   * at a time in queue order (settled tail), so an edit can never render from
   * text a concurrent reload is busy replacing.
   */
  private operations: Promise<void> = Promise.resolve()
  /** Set at dispose: refuse new writes and let in-flight work no-op. */
  private closed = false

  /** Opaque read of {@link closed}: control flow cannot narrow it across awaits. */
  private isClosed(): boolean {
    return this.closed
  }

  constructor(ctx: Context, public config: Config) {
    super(ctx)
    // Programmatic construction may bypass Schemastery normalization; resolve
    // the same defaults in one explicit step either way.
    this.spec = resolveSpec(config)
  }

  /** The inherited-environment value for a reference, or `undefined` when empty or unset. */
  private inherited(ref: CredentialRef): string | undefined {
    const entry = launchEnvironmentOf(this.ctx).getFrom(ref, ['process'])
    return entry !== undefined && entry.value.length > 0 ? entry.value : undefined
  }

  /**
   * The `.env` fallback for a reference — below the managed store, never above
   * it. The invoking project ranks over the user's home file, matching the
   * environment layering: the more specific location wins.
   */
  private dotenvFallback(ref: CredentialRef): LaunchEnvironmentEntry | undefined {
    const entry = launchEnvironmentOf(this.ctx).getFrom(ref, ['project-env', 'user-env'])
    return entry !== undefined && entry.value.length > 0 ? entry : undefined
  }

  async* [Service.init](): AsyncGenerator<() => Promise<void> | void, void, void> {
    yield async () => {
      // Drain: refuse new operations, then settle the queued ones so disposal
      // completes only once storage is quiescent.
      this.closed = true
      await this.operations
    }
    await this.loadInitial()
    if (!this.spec.watch) return
    const watcher = chokidarWatch(await canonicalizeWatchPath(this.spec.filename), {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: this.spec.debounceMs,
        pollInterval: Math.max(1, Math.min(this.spec.debounceMs, 10)),
      },
    })
    watcher.on('all', () => {
      if (this.closed) return
      this.queueRefresh()
    })
    watcher.on('ready', () => {
      // The initial load raced the watcher's own setup: a change written
      // between that read and the watcher becoming active never fires an
      // event. One reconcile at ready closes the gap.
      if (this.closed) return
      this.queueRefresh()
    })
    const reportWatcherError = (error: unknown): void => {
      // A watcher error after disposal is not actionable: the watched home is
      // going away with this provider, and logging it would be noise.
      if (this.closed) return
      this.ctx.logger.warn('credentials-local: watcher error on %s', this.spec.filename)
      this.ctx.logger.warn(error)
    }
    watcher.on('error', reportWatcherError)
    yield async () => {
      // Quiesce: stop accepting events, close the watcher, then wait out any
      // queued or in-flight operation so nothing publishes after disposal.
      this.closed = true
      // `close()` drops every listener but leaves a scheduled write-settle
      // poll; its straggler stats the document this teardown is deleting,
      // which Windows reports as EPERM, and an 'error' emission with no
      // listener is rethrown as an uncaught exception. Re-attach across the
      // close so that straggler stays inside this provider.
      const closing = watcher.close()
      watcher.on('error', reportWatcherError)
      await closing
      await this.operations
    }
  }

  override resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const stored = this.values.get(ref)
    if (stored !== undefined) return Promise.resolve({ value: stored, source: 'file' })
    const inherited = this.inherited(ref)
    if (inherited !== undefined) return Promise.resolve({ value: inherited, source: 'env' })
    const fallback = this.dotenvFallback(ref)
    if (fallback !== undefined) return Promise.resolve({ value: fallback.value, source: fallback.source })
    return Promise.resolve(undefined)
  }

  override describe(ref: CredentialRef): Promise<CredentialInfo> {
    const stored = this.values.get(ref)
    if (stored !== undefined) return Promise.resolve({ configured: true, source: 'file', writable: true, masked: maskCredential(stored) })
    // Every reference is writable: a set writes the managed file, which
    // outranks every fallback, and an unset exposes the fallback again.
    if (this.inherited(ref) !== undefined) return Promise.resolve({ configured: true, source: 'env', writable: true })
    const fallback = this.dotenvFallback(ref)
    if (fallback !== undefined) return Promise.resolve({ configured: true, source: fallback.source, writable: true })
    return Promise.resolve({ configured: false, writable: true })
  }

  override async set(ref: CredentialRef, value: string): Promise<void> {
    if (value.length === 0) {
      throw new Error(`credentials-local: an empty value cannot be stored for "${ref}"; use unset`)
    }
    await this.write(ref, value)
  }

  override async unset(ref: CredentialRef): Promise<void> {
    await this.write(ref, undefined)
  }

  override readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return Promise.resolve(this.records.get(key))
  }

  override describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    const stored = this.records.get(key)
    // Presence is the whole fact here: no layer ranks above this document for
    // a record, so nothing can shadow one, and an api-key record carrying
    // neither a key nor environment values is a deliberate statement rather
    // than a blank.
    if (stored === undefined) return Promise.resolve({ configured: false, writable: true })
    return Promise.resolve({ configured: true, kind: stored.kind, writable: true })
  }

  override listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return Promise.resolve([...this.records].map(([key, record]) => ({
      // The parser has already proven every stored key addressable.
      key: parseCredentialKey(key),
      kind: record.kind,
    })))
  }

  override async modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    if (this.isClosed()) throw new Error(`credentials-local is disposed: cannot modify "${key}"`)
    return this.enqueue(async () => {
      if (this.isClosed()) {
        throw new Error(`credentials-local was disposed before the queued "${key}" modify ran`)
      }
      await mkdir(dirname(this.spec.filename), { recursive: true, mode: 0o700 })
      return withFileLock(this.spec.filename, async () => {
        // Read-modify-write: `mutate` must decide against the record as it
        // stands now, not as this process last saw it — another process may
        // have rotated it since.
        await this.reconcileFromDisk()
        const current = this.records.get(key)
        const next = await mutate(current)
        if (next === undefined) return current
        // Admitted before it is rendered: what the read path would refuse is
        // refused here first, so a caller can never persist a document the
        // next boot rejects, and a value refused here has not been stored.
        if (next.kind === 'grant') assertJsonValue(`record "${key}" payload`, next.payload, new Set())
        else assertStorableApiKey(key, next)
        const nextText = renderRecord(this.text, key, next)
        // 0600: a document holding secrets is never world-readable.
        await writeFileAtomic(this.spec.filename, nextText, { mode: 0o600, dirMode: 0o700 })
        this.text = nextText
        this.records.set(key, next)
        // After the commit, on the same terms as a reference write.
        this.notifyRecordUpdated(key)
        return next
      }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
    })
  }

  override async deleteRecord(key: CredentialKey): Promise<void> {
    if (this.isClosed()) throw new Error(`credentials-local is disposed: cannot delete "${key}"`)
    await this.enqueue(async () => {
      if (this.isClosed()) {
        throw new Error(`credentials-local was disposed before the queued "${key}" delete ran`)
      }
      await mkdir(dirname(this.spec.filename), { recursive: true, mode: 0o700 })
      await withFileLock(this.spec.filename, async () => {
        await this.reconcileFromDisk()
        if (!this.records.has(key)) return
        const nextText = renderRecord(this.text, key, undefined)
        await writeFileAtomic(this.spec.filename, nextText, { mode: 0o600, dirMode: 0o700 })
        this.text = nextText
        this.records.delete(key)
        this.notifyRecordUpdated(key)
      }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
    })
  }

  /** Queue one exclusive document operation behind every earlier one. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.operations.then(operation)
    this.operations = task.then(() => undefined, () => undefined)
    return task
  }

  /** Queue a reload; `refresh()` contains its own failures, so the queued task never rejects. */
  private queueRefresh(): void {
    void this.enqueue(() => this.refresh())
  }

  /** Queue one line edit; disposal is checked on entry and again when the queued edit runs. */
  private async write(ref: CredentialRef, value: string | undefined): Promise<void> {
    const verb = value === undefined ? 'unset' : 'set'
    if (this.isClosed()) {
      throw new Error(`credentials-local is disposed: cannot ${verb} "${ref}"`)
    }
    return this.enqueue(async () => {
      if (this.isClosed()) {
        throw new Error(`credentials-local was disposed before the queued "${ref}" ${verb} ran`)
      }
      // The writer lock's exclusive create needs the parent to exist; 0700
      // because the harness home holds user-private data.
      await mkdir(dirname(this.spec.filename), { recursive: true, mode: 0o700 })
      await withFileLock(this.spec.filename, async () => {
        // Read-modify-write: fold in any on-disk state this process has not
        // observed yet — an external edit still inside the watcher debounce
        // window, a change the watcher missed, or another process's write —
        // so the line edit below can never resurrect a stale document.
        await this.reconcileFromDisk()
        const existing = this.values.get(ref)
        if (value === undefined && existing === undefined) return
        const nextText = renderRef(this.text, ref, value)
        // 0600: a document holding secrets is never world-readable.
        await writeFileAtomic(this.spec.filename, nextText, { mode: 0o600, dirMode: 0o700 })
        this.text = nextText
        if (value === undefined) this.values.delete(ref)
        else this.values.set(ref, value)
        // After the commit: a broken observer must never make the durable
        // write look failed.
        this.notifyUpdated(ref)
      }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
    })
  }

  /**
   * Boot read: an absent file is an empty store; an invalid one fails the
   * plugin's activation, because a credentials document that exists but
   * cannot be trusted must never be treated as "no credentials stored". The
   * one exception is the recognized pre-release flat layout, which is
   * upgraded in place first — a key stored by an earlier build must survive
   * the layout change without a hand edit.
   */
  private async loadInitial(): Promise<void> {
    await assertOwnerOnly(this.spec.filename)
    let text: string
    try {
      text = await readFile(this.spec.filename, 'utf8')
    } catch (error) {
      if (!isENOENT(error)) throw error
      return
    }
    if (renderFlatLayoutMigration(text) !== undefined) text = await this.migrateFlatDocument()
    const document = parseCredentialsDocument(text, this.spec.filename)
    this.warnIgnoredKeys(document)
    this.values = document.refs
    this.records = document.records
    this.text = text
  }

  /**
   * One-shot upgrade of the recognized pre-release flat layout, before the
   * watcher exists. The rewrite runs under the document's writer lock and
   * re-reads first — a concurrent boot may have migrated already — and
   * whatever the re-read finds that is not the flat layout is returned
   * untouched for the ordinary parse. Values are carried verbatim; only the
   * enclosing layout changes. Remove with the pre-release stance at the
   * first tagged release.
   * @returns the document text this boot should parse.
   */
  private async migrateFlatDocument(): Promise<string> {
    return withFileLock(this.spec.filename, async () => {
      const current = await readFile(this.spec.filename, 'utf8')
      const migrated = renderFlatLayoutMigration(current)
      /* v8 ignore next 2 -- the losing side of the cross-process migration race:
         another boot rewrote the document between the unlocked recognize and
         this lock. That interleaving cannot be scheduled deterministically
         through a whole boot (migration.spec drives it best-effort); the
         decision itself is the recognizer's covered versioned-document decline. */
      if (migrated === undefined) return current
      // 0600: a document holding secrets is never world-readable.
      await writeFileAtomic(this.spec.filename, migrated, { mode: 0o600, dirMode: 0o700 })
      this.ctx.logger.info(
        'credentials-local: migrated %s to the version %d layout; values are unchanged',
        this.spec.filename,
        DOCUMENT_VERSION,
      )
      return migrated
    }, { waitMs: DOCUMENT_LOCK_WAIT_MS })
  }

  /**
   * Re-read the document after a watcher event. Unchanged content (including
   * this provider's own writes) is a no-op; an unreadable document keeps the
   * last good snapshot and warns — a live hot-reload must never take the
   * process down.
   */
  private async refresh(): Promise<void> {
    if (this.closed) return
    try {
      await this.reconcileFromDisk()
    } catch (error) {
      this.ctx.logger.warn('credentials-local: reload failed at %s; keeping the last good document', this.spec.filename)
      this.ctx.logger.warn(error)
    }
  }

  /**
   * Compare the on-disk text against the cache and publish any difference
   * into the seam. Absence publishes the empty store; an unreadable or
   * invalid document throws, so each caller picks its policy — a reload warns
   * and keeps the last good snapshot, a write fails loud rather than
   * overwriting a document it could not understand.
   */
  private async reconcileFromDisk(): Promise<void> {
    // Re-checked on every reload and before every write: an external editor or
    // a restored backup can loosen the mode after boot.
    await assertOwnerOnly(this.spec.filename)
    let text: string | undefined
    try {
      text = await readFile(this.spec.filename, 'utf8')
    } catch (error) {
      if (!isENOENT(error)) throw error
      text = undefined
    }
    if (text === this.text || this.isClosed()) return
    const next = text === undefined
      ? { refs: new Map<string, string>(), records: new Map<string, CredentialRecord>(), ignoredKeys: [] }
      : parseCredentialsDocument(text, this.spec.filename)
    this.warnIgnoredKeys(next)
    const changedRefs = this.changedRefs(this.values, next.refs)
    const changedRecords = this.changedRecords(this.records, next.records)
    this.text = text
    this.values = next.refs
    this.records = next.records
    for (const ref of changedRefs) this.notifyUpdated(ref)
    for (const key of changedRecords) this.notifyRecordUpdated(key)
  }

  /** Report how many top-level keys resolve nothing. Their names are not printed: a key may be a misplaced value. */
  private warnIgnoredKeys(document: CredentialsDocument): void {
    const count = document.ignoredKeys.length
    if (count === 0) return
    this.ctx.logger.warn(
      'credentials-local: ignoring %d unknown top-level %s in %s; only `refs` and `records` entries resolve',
      count,
      count === 1 ? 'key' : 'keys',
      this.spec.filename,
    )
  }

  /** Entries whose stored value changed; the parser has already proven every key addressable. */
  private changedRefs(prev: Map<string, string>, next: Map<string, string>): CredentialRef[] {
    const changed: CredentialRef[] = []
    for (const key of new Set([...prev.keys(), ...next.keys()])) {
      if (prev.get(key) === next.get(key)) continue
      changed.push(credentialRef(key))
    }
    return changed
  }

  /** Records whose stored value changed; the parser has already proven every key addressable. */
  private changedRecords(
    prev: Map<string, CredentialRecord>,
    next: Map<string, CredentialRecord>,
  ): CredentialKey[] {
    const changed: CredentialKey[] = []
    for (const key of new Set([...prev.keys(), ...next.keys()])) {
      if (sameJsonValue(prev.get(key), next.get(key))) continue
      changed.push(parseCredentialKey(key))
    }
    return changed
  }
}

export default LocalCredentialProvider
