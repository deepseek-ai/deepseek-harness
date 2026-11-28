/** Locates and reads the configuration files an import takes MCP servers from. */
import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readClaudeCodeServers } from './import-claude-code.ts'
import { readCodexServers } from './import-codex.ts'
import type { ImportCandidate } from './import-shared.ts'
import type { ImportSourceKind } from './types.ts'

/** One configuration file an import reads. */
export interface ImportFile {
  readonly kind: ImportSourceKind
  readonly path: string
}

/**
 * What reading one configuration file yields: absent, unreadable with the file system's failure (`access`), unreadable
 * because the text does not parse into the tables that hold servers (`syntax`), or the servers the file holds.
 */
export type ImportReading =
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable'; readonly reason: 'access'; readonly error: unknown }
  | { readonly state: 'unreadable'; readonly reason: 'syntax' }
  | { readonly state: 'read'; readonly servers: readonly ImportCandidate[] }

const READERS = {
  'codex': readCodexServers,
  'claude-code': readClaudeCodeServers,
} satisfies Record<ImportSourceKind, (text: string) => ImportCandidate[]>

/** The directory a variable names, or undefined when the variable is unset or blank. */
function directory(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value
}

/**
 * Locate the user-level configuration file of each tool, as the tool itself does.
 * @param codexHome - the value of `CODEX_HOME`, which replaces `<home>/.codex` unless it is unset or blank.
 * @param claudeConfigDir - the value of `CLAUDE_CONFIG_DIR`, which replaces `<home>` unless it is unset or blank.
 * @param home - the user's home directory.
 * @returns the Codex `config.toml`, then the Claude Code `.claude.json`, each with an absolute path.
 */
export function importFiles(codexHome: string | undefined, claudeConfigDir: string | undefined, home: string): readonly ImportFile[] {
  return [
    { kind: 'codex', path: resolve(directory(codexHome) ?? join(home, '.codex'), 'config.toml') },
    { kind: 'claude-code', path: resolve(directory(claudeConfigDir) ?? home, '.claude.json') },
  ]
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/**
 * Read the servers one configuration file holds.
 * @param file - the file.
 * @returns the reading; no failure rejects.
 */
export async function readSource(file: ImportFile): Promise<ImportReading> {
  let text: string
  try {
    text = await readFile(file.path, 'utf8')
  } catch (error) {
    return isNotFound(error) ? { state: 'missing' } : { state: 'unreadable', reason: 'access', error }
  }
  try {
    return { state: 'read', servers: READERS[file.kind](text) }
  } catch {
    // A parser's message quotes the file's text, which can hold a credential, so the failure is not kept.
    return { state: 'unreadable', reason: 'syntax' }
  }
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
