/**
 * What the import adapters share: the adapter of one tool, the server an adapter reads from the tool's configuration
 * file, and the reader of one entry's fields.
 */
import { resolve } from 'node:path'
import type { ImportBlock, ImportSourceKind } from '../types.ts'

/** A parsed TOML table or JSON object whose values are unchecked. */
export type Table = Readonly<Record<string, unknown>>

/** What a tool's configuration file states of every server entry. */
export interface FoundEntry {
  readonly name: string
  /** The project directory the tool limits the server to. */
  readonly project?: string | undefined
  /** Whether the tool has the server switched off. */
  readonly disabled: boolean
}

/**
 * One server as a tool's configuration file states it: a local command with its arguments and working directory, the
 * URL of a remote server, or the reason the entry yields neither. An adapter reads no other field of an entry, and
 * returns each text as the file holds it.
 */
export type FoundServer = FoundEntry & (
  | { readonly transport: 'stdio'; readonly command: string; readonly args: readonly string[]; readonly cwd: string }
  | { readonly transport: 'streamable-http'; readonly url: string }
  | { readonly blocked: ImportBlock })

/**
 * Reads the MCP servers of one tool. An adapter holds the tool's rules and none of the server form's: the import
 * decides what the form can hold of each server an adapter returns.
 */
export interface ImportAdapter<Kind extends ImportSourceKind = ImportSourceKind> {
  /** The tool the adapter reads. */
  readonly kind: Kind
  /**
   * Locate the tool's user-level configuration file, as the tool itself does.
   * @param inherited - reads a variable of the environment the Host process inherited.
   * @param home - the user's home directory.
   * @returns the file's absolute path.
   */
  locate(inherited: (name: string) => string | undefined, home: string): string
  /**
   * Read the servers a configuration file holds, by the rules the tool applies to an entry.
   * @param text - the file's text.
   * @returns one server per entry, in the file's order.
   * @throws when the text does not parse into the tables that hold servers.
   */
  read(text: string): FoundServer[]
}

/**
 * Locate a tool's configuration file.
 * @param named - the directory a variable of the tool names, or undefined when the variable is unset.
 * @param fallback - the directory the tool uses while the variable is unset or blank.
 * @param file - the file's name.
 * @returns the file's absolute path; a relative directory resolves against the working directory.
 */
export function fileIn(named: string | undefined, fallback: string, file: string): string {
  return resolve(named === undefined || named.trim() === '' ? fallback : named, file)
}

/**
 * Find the home directory for a tool that keeps its file under it and has no variable for another directory.
 * @param inherited - reads a variable of the environment the Host process inherited.
 * @param home - the user's home directory.
 * @returns the directory `HOME` names, or else the one `USERPROFILE` names, or else `home`; a blank variable names none.
 */
export function userHome(inherited: (name: string) => string | undefined, home: string): string {
  return inherited('HOME')?.trim() || inherited('USERPROFILE')?.trim() || home
}

/**
 * Tell whether a parsed value is a table.
 * @param value - the value.
 * @returns whether it is an object other than an array.
 */
export function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read a field that holds a table.
 * @param owner - the table that has the field.
 * @param key - the field.
 * @returns the table, empty when the field is absent or null.
 * @throws TypeError when the field holds any other value.
 */
export function tableAt(owner: Table, key: string): Table {
  const value = owner[key] ?? {}
  if (!isTable(value)) throw /* plain-error: read() fails as its parser does; the caller reports an unparseable file. */ new TypeError(`${key} is not an object`)
  return value
}

function isText(value: unknown): value is string {
  return typeof value === 'string'
}

function isList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isText)
}

function isFlag(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

/** Reads the fields of one source entry and keeps the first field whose value has another type than the one read. */
export class Fields {
  private readonly table: Table
  private first: string | undefined

  /** @param table - the entry. */
  constructor(table: Table) {
    this.table = table
  }

  /** The first field read so far whose value has another type than the one read. */
  get bad(): string | undefined {
    return this.first
  }

  /**
   * Read a string field.
   * @param key - the field.
   * @returns the string, or undefined when the field is absent.
   */
  text(key: string): string | undefined {
    return this.read(key, isText)
  }

  /**
   * Read a field that lists strings.
   * @param key - the field.
   * @returns the strings, none when the field is absent.
   */
  list(key: string): readonly string[] {
    return this.read(key, isList) ?? []
  }

  /**
   * Read a boolean field.
   * @param key - the field.
   * @returns the boolean, or undefined when the field is absent.
   */
  flag(key: string): boolean | undefined {
    return this.read(key, isFlag)
  }

  private read<T>(key: string, is: (value: unknown) => value is T): T | undefined {
    const value = this.table[key]
    if (value === undefined || is(value)) return value
    this.first ??= key
    return undefined
  }
}

/**
 * Block an entry for one of its fields.
 * @param field - the field the adapter cannot read, or undefined when there is none.
 * @returns the block, or undefined without a field.
 */
export function entryBlock(field: string | undefined): ImportBlock | undefined {
  return field === undefined ? undefined : { kind: 'entry', detail: field }
}

/**
 * Describe an entry that yields neither a command nor a URL an import could write.
 * @param shown - the entry's name, and its project directory when it has one.
 * @param blocked - why the entry cannot be imported.
 * @returns the server.
 */
export function blockedServer(shown: Pick<FoundEntry, 'name' | 'project'>, blocked: ImportBlock): FoundServer {
  return { ...shown, disabled: false, blocked }
}
