/**
 * What the two import readers share: the candidate that an entry of a source file becomes, the reader of one entry's
 * fields, and the conversion of a readable entry to the draft an import saves.
 */
import { emptyDraft, validateDraft } from './server-form.ts'
import type { ImportBlock, ServerDraft } from './types.ts'

/** A parsed TOML table or JSON object whose values are unchecked. */
export type Table = Readonly<Record<string, unknown>>

/** What the preview shows of one found server. */
interface CandidateView {
  readonly name: string
  /** The project directory of a Claude Code local-scope server. */
  readonly project?: string | undefined
  /** Whether the source tool has the server switched off. */
  readonly disabled: boolean
}

/** One server a source file holds: blocked, or the draft an import saves. */
export type ImportCandidate = CandidateView & ({ readonly blocked: ImportBlock } | { readonly draft: ServerDraft })

/**
 * One readable source entry: a local command with its arguments and working directory, or the URL of a remote server.
 * An import reads no other field of an entry.
 */
export type ServerSpec = CandidateView & (
  | { readonly transport: 'stdio'; readonly command: string; readonly args: readonly string[]; readonly cwd: string }
  | { readonly transport: 'streamable-http'; readonly url: string })

const EXPRESSION = /\$\{[^}]*\}/

/**
 * Tell whether a parsed value is a table.
 * @param value - the value.
 * @returns whether it is an object other than an array.
 */
export function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
 * @param field - the field the import cannot read, or undefined when there is none.
 * @returns the block, or undefined without a field.
 */
export function entryBlock(field: string | undefined): ImportBlock | undefined {
  return field === undefined ? undefined : { kind: 'entry', detail: field }
}

/**
 * Describe a source entry no import can write.
 * @param shown - the entry's name, and its project directory when it has one.
 * @param blocked - why the entry cannot be imported.
 * @returns the candidate.
 */
export function blockedCandidate(shown: Pick<CandidateView, 'name' | 'project'>, blocked: ImportBlock): ImportCandidate {
  return { ...shown, disabled: false, blocked }
}

function blockOf(draft: ServerDraft): ImportBlock | undefined {
  // The server form trims each argument and drops an empty one, so it cannot hold these.
  if (draft.args.some(arg => arg === '' || arg !== arg.trim())) return { kind: 'entry', detail: 'args' }
  // The MCP manager expands `${…}` in these texts as a credential reference, and an import writes none.
  if ([draft.command, ...draft.args, draft.cwd, draft.url].some(text => EXPRESSION.test(text))) return { kind: 'template' }
  const problems = validateDraft(draft, [])
  return problems.length > 0 ? { kind: 'draft', problems } : undefined
}

/**
 * Convert a readable source entry.
 * @param spec - the entry.
 * @returns the candidate: blocked when the server form or the MCP manager cannot hold the entry, otherwise the draft of
 * a command without environment variables, or of a remote server without headers and without authentication.
 */
export function candidateOf(spec: ServerSpec): ImportCandidate {
  const { name, project, disabled } = spec
  const draft: ServerDraft = spec.transport === 'stdio'
    ? { ...emptyDraft(), name, transport: 'stdio', command: spec.command, args: spec.args, cwd: spec.cwd }
    : { ...emptyDraft(), name, url: spec.url }
  const blocked = blockOf(draft)
  return blocked === undefined ? { name, project, disabled, draft } : { name, project, disabled, blocked }
}
