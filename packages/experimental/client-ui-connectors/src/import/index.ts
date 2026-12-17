/**
 * Reads the configuration files an import takes MCP servers from, each through its tool's adapter, and decides what the
 * server form can hold of each server an adapter returns.
 */
import { readFile, stat } from 'node:fs/promises'
import type { FoundEntry, FoundServer, ImportAdapter } from './adapter.ts'
import { antigravityAdapter } from './antigravity.ts'
import { claudeCodeAdapter } from './claude-code.ts'
import { codexAdapter } from './codex.ts'
import { kimiCodeAdapter } from './kimi-code.ts'
import { zcodeAdapter } from './zcode.ts'
import { emptyDraft, validateDraft } from '../server-form.ts'
import type { ImportBlock, ImportSourceKind, ServerDraft } from '../types.ts'

/** One configuration file an import reads. */
export interface ImportFile {
  readonly kind: ImportSourceKind
  readonly path: string
}

/** One server a source file holds: blocked, or the draft an import saves. */
export type ImportCandidate = FoundEntry & ({ readonly blocked: ImportBlock } | { readonly draft: ServerDraft })

/**
 * What reading one configuration file yields: absent, unreadable with the file system's failure (`access`), unreadable
 * because the text does not parse into the tables that hold servers (`syntax`), or the servers the file holds.
 */
export type ImportReading =
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable'; readonly reason: 'access'; readonly error: unknown }
  | { readonly state: 'unreadable'; readonly reason: 'syntax' }
  | { readonly state: 'read'; readonly servers: readonly ImportCandidate[] }

/** One configuration file of a scan, with what reading it yielded. */
export interface SourceReading {
  readonly file: ImportFile
  readonly reading: ImportReading
}

// The adapter of each tool, in the order a scan answers the files.
const ADAPTERS: { readonly [Kind in ImportSourceKind]: ImportAdapter<Kind> } = {
  'codex': codexAdapter,
  'claude-code': claudeCodeAdapter,
  'kimi-code': kimiCodeAdapter,
  'zcode': zcodeAdapter,
  'antigravity': antigravityAdapter,
}

const EXPRESSION = /\$\{[^}]*\}/

function blockOf(draft: ServerDraft): ImportBlock | undefined {
  // The server form trims each argument and drops an empty one, so it cannot hold these.
  if (draft.args.some(arg => arg === '' || arg !== arg.trim())) return { kind: 'entry', detail: 'args' }
  // The MCP manager expands `${…}` in these texts as a credential reference, and an import writes none.
  if ([draft.command, ...draft.args, draft.cwd, draft.url].some(text => EXPRESSION.test(text))) return { kind: 'template' }
  const problems = validateDraft(draft, [])
  return problems.length > 0 ? { kind: 'draft', problems } : undefined
}

/**
 * Decide what the server form can hold of one server an adapter returned.
 * @param found - the server as its tool's file states it.
 * @returns the candidate: blocked for the adapter's reason, or because the server form or the MCP manager cannot hold
 * the server, otherwise the draft of a command without environment variables, or of a remote server without headers
 * and without authentication.
 */
export function candidateOf(found: FoundServer): ImportCandidate {
  const { name, project, disabled } = found
  if ('blocked' in found) return { name, project, disabled, blocked: found.blocked }
  const draft: ServerDraft = found.transport === 'stdio'
    ? { ...emptyDraft(), name, transport: 'stdio', command: found.command, args: found.args, cwd: found.cwd }
    : { ...emptyDraft(), name, url: found.url }
  const blocked = blockOf(draft)
  return blocked === undefined ? { name, project, disabled, draft } : { name, project, disabled, blocked }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Read one configuration file through its tool's adapter; every server the adapter returns passes {@link candidateOf}. */
async function readWith(adapter: ImportAdapter, path: string): Promise<ImportReading> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    return isNotFound(error) ? { state: 'missing' } : { state: 'unreadable', reason: 'access', error }
  }
  let found: FoundServer[]
  try {
    found = adapter.read(text)
  } catch {
    // A parser's message quotes the file's text, which can hold a credential, so the failure is not kept.
    return { state: 'unreadable', reason: 'syntax' }
  }
  return { state: 'read', servers: found.map(candidateOf) }
}

/**
 * Read the configuration file of each tool an import takes servers from.
 * @param inherited - reads a variable of the environment the Host process inherited.
 * @param home - the user's home directory.
 * @returns each tool's file with what reading it yielded, in the order of the tools; no failure rejects.
 */
export function readSources(inherited: (name: string) => string | undefined, home: string): Promise<readonly SourceReading[]> {
  return Promise.all(Object.values(ADAPTERS).map(async (adapter) => {
    const file = { kind: adapter.kind, path: adapter.locate(inherited, home) }
    return { file, reading: await readWith(adapter, file.path) }
  }))
}

/**
 * Find the directories among some paths.
 * @param paths - the paths to examine, each once.
 * @returns the paths that name a directory; a path the file system cannot examine names none.
 */
export async function directoriesAmong(paths: Iterable<string>): Promise<ReadonlySet<string>> {
  const distinct = [...new Set(paths)]
  const found = await Promise.all(distinct.map(async (path) => {
    try {
      return (await stat(path)).isDirectory()
    } catch {
      // The server that would run in a path that cannot be examined is blocked like one whose directory is gone.
      return false
    }
  }))
  return new Set(distinct.filter((_, index) => found[index]))
}
